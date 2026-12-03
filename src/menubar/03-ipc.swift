// Low-latency POSIX Unix Domain Socket NDJSON client for macOS MenuBar IPC.
// Connects synchronously on AF_UNIX, switches fd to O_NONBLOCK for DispatchSourceRead,
// pushes instant state/show frames to the main thread, and falls back to cmds/*.json when disconnected.

import Foundation
import Darwin

final class MenuSocketClient {
    let sockPath: String
    var onState: ((MenuState) -> Void)?
    var onShow: (() -> Void)?

    private let ioQueue = DispatchQueue(label: "com.matsurimw.agentdeck.menubar.ipc")
    private var fd: Int32 = -1
    private var readSource: DispatchSourceRead?
    private var recvBuffer = Data()
    private var lastConnectAttempt: TimeInterval = 0

    private struct Envelope: Decodable {
        let type: String
        let payload: MenuState?
    }

    init(sockPath: String) {
        self.sockPath = sockPath
    }

    deinit {
        disconnect()
    }

    var isConnected: Bool {
        ioQueue.sync { fd >= 0 }
    }

    func connectIfNeeded(force: Bool = false) {
        guard !sockPath.isEmpty else { return }
        ioQueue.async { [weak self] in
            self?.connectLocked(force: force)
        }
    }

    func disconnect() {
        ioQueue.sync { [weak self] in
            self?.disconnectLocked()
        }
    }

    @discardableResult
    func sendCommand(_ payload: [String: Any]) -> Bool {
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              var line = String(data: jsonData, encoding: .utf8) else {
            return false
        }
        line.append("\n")
        let bytes = Array(line.utf8)
        return ioQueue.sync {
            if fd < 0 { connectLocked(force: true) }
            guard fd >= 0 else { return false }
            let written = bytes.withUnsafeBytes { raw -> Int in
                guard let base = raw.baseAddress else { return -1 }
                return Darwin.write(fd, base, bytes.count)
            }
            if written != bytes.count {
                disconnectLocked()
                return false
            }
            return true
        }
    }

    private func connectLocked(force: Bool) {
        if fd >= 0 { return }
        let now = Date().timeIntervalSince1970
        if !force, now - lastConnectAttempt < 1.5 { return }
        lastConnectAttempt = now

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathCString = sockPath.utf8CString
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
        guard pathCString.count <= maxLen else { return }
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            raw.initializeMemory(as: UInt8.self, repeating: 0)
            for (idx, byte) in pathCString.enumerated() {
                raw[idx] = UInt8(bitPattern: byte)
            }
        }

        let sock = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard sock >= 0 else { return }

        let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { ptr in
                Darwin.connect(sock, ptr, addrLen)
            }
        }
        guard rc == 0 else {
            Darwin.close(sock)
            return
        }

        _ = fcntl(sock, F_SETFL, O_NONBLOCK)
        var noSigPipe: Int32 = 1
        _ = setsockopt(sock, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

        self.fd = sock
        self.recvBuffer.removeAll(keepingCapacity: true)

        let source = DispatchSource.makeReadSource(fileDescriptor: sock, queue: ioQueue)
        source.setEventHandler { [weak self] in
            self?.readAvailableLocked()
        }
        source.setCancelHandler {
            Darwin.close(sock)
        }
        self.readSource = source
        source.resume()
    }

    private func disconnectLocked() {
        if let src = readSource {
            readSource = nil
            fd = -1
            src.cancel()
        } else if fd >= 0 {
            Darwin.close(fd)
            fd = -1
        }
        recvBuffer.removeAll(keepingCapacity: false)
    }

    private func readAvailableLocked() {
        guard fd >= 0 else { return }
        var chunk = [UInt8](repeating: 0, count: 8192)
        while true {
            let n = Darwin.read(fd, &chunk, chunk.count)
            if n > 0 {
                recvBuffer.append(contentsOf: chunk[0..<n])
                if recvBuffer.count > 1_048_576 {
                    disconnectLocked()
                    return
                }
            } else if n == 0 {
                disconnectLocked()
                return
            } else {
                if errno == EAGAIN || errno == EWOULDBLOCK { break }
                disconnectLocked()
                return
            }
        }
        drainLinesLocked()
    }

    private func drainLinesLocked() {
        let newline = Data([0x0A])
        while let range = recvBuffer.range(of: newline) {
            let lineData = recvBuffer.subdata(in: 0..<range.lowerBound)
            recvBuffer.removeSubrange(0..<range.upperBound)
            guard !lineData.isEmpty,
                  let env = try? JSONDecoder().decode(Envelope.self, from: lineData) else {
                continue
            }
            if env.type == "state", let next = env.payload {
                DispatchQueue.main.async { [weak self] in
                    self?.onState?(next)
                }
            } else if env.type == "show" {
                DispatchQueue.main.async { [weak self] in
                    self?.onShow?()
                }
            }
        }
    }
}
