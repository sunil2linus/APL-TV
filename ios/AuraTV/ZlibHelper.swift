import Foundation
import zlib

enum ZlibHelper {
    /// Decompresses a gzip (RFC 1952) buffer using libz.
    static func gunzip(_ data: Data) -> Data? {
        guard data.count >= 2, data[data.startIndex] == 0x1f, data[data.startIndex + 1] == 0x8b else {
            return nil
        }
        return inflate(data, windowBits: 15 + 32)
    }

    /// Decompresses a raw DEFLATE stream (windowBits = -15), as stored inside ZIP entries.
    static func inflateRaw(_ data: Data) -> Data? {
        inflate(data, windowBits: -MAX_WBITS)
    }

    private static func inflate(_ data: Data, windowBits: Int32) -> Data? {
        guard !data.isEmpty else { return Data() }
        var stream = z_stream()
        var status = inflateInit2_(&stream, windowBits, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        defer { inflateEnd(&stream) }

        var output = Data(capacity: max(data.count * 2, 4096))
        let chunkSize = 65536
        var chunk = [UInt8](repeating: 0, count: chunkSize)

        let ok: Bool = data.withUnsafeBytes { rawBuffer in
            guard let basePtr = rawBuffer.bindMemory(to: Bytef.self).baseAddress else { return false }
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: basePtr)
            stream.avail_in = uInt(data.count)

            repeat {
                let produced = chunk.withUnsafeMutableBufferPointer { outBuf -> Int in
                    stream.next_out = outBuf.baseAddress
                    stream.avail_out = uInt(chunkSize)
                    status = zlib.inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if produced > 0 {
                    output.append(contentsOf: chunk[0..<produced])
                }
                if output.count > 256 * 1024 * 1024 {
                    return false
                }
            } while status == Z_OK
            return status == Z_STREAM_END
        }
        return ok ? output : nil
    }

    /// Extracts the best subtitle file (.srt/.vtt/.sub/.ass/.ssa) from a ZIP archive, matching `ep` (e.g. "S01E02") when given.
    static func extractSubtitleFromZip(_ zipData: Data, episode: String?) -> Data? {
        let bytes = [UInt8](zipData)
        guard bytes.count >= 22 else { return nil }

        let want = (episode ?? "").lowercased()
        var epRegex: NSRegularExpression? = nil
        if let m = try? NSRegularExpression(pattern: "^s(\\d+)e(\\d+)$", options: []),
           let match = m.firstMatch(in: want, options: [], range: NSRange(location: 0, length: want.utf16.count)),
           let sRange = Range(match.range(at: 1), in: want),
           let eRange = Range(match.range(at: 2), in: want),
           let sNum = Int(want[sRange]),
           let eNum = Int(want[eRange]) {
            epRegex = try? NSRegularExpression(pattern: "s0*\(sNum)\\W?e0*\(eNum)(?!\\d)", options: [.caseInsensitive])
        }

        // Locate End of Central Directory (EOCD) signature 0x06054b50 from end of file.
        let minEocd = max(0, bytes.count - 65557)
        var eocdOffset = -1
        for i in stride(from: bytes.count - 22, through: minEocd, by: -1) {
            if bytes[i] == 0x50 && bytes[i + 1] == 0x4b && bytes[i + 2] == 0x05 && bytes[i + 3] == 0x06 {
                eocdOffset = i
                break
            }
        }

        var best: Data? = nil
        var bestEp: Data? = nil
        var bestSrt = false
        let subExts = [".srt", ".vtt", ".sub", ".ass", ".ssa"]

        if eocdOffset >= 0 {
            let entryCount = Int(readU16(bytes, eocdOffset + 10))
            var cdOffset = Int(readU32(bytes, eocdOffset + 16))
            for _ in 0..<entryCount {
                guard cdOffset + 46 <= bytes.count,
                      bytes[cdOffset] == 0x50, bytes[cdOffset + 1] == 0x4b,
                      bytes[cdOffset + 2] == 0x01, bytes[cdOffset + 3] == 0x02 else { break }
                let method = Int(readU16(bytes, cdOffset + 10))
                let compSize = Int(readU32(bytes, cdOffset + 20))
                let uncompSize = Int(readU32(bytes, cdOffset + 24))
                let nameLen = Int(readU16(bytes, cdOffset + 28))
                let extraLen = Int(readU16(bytes, cdOffset + 30))
                let commentLen = Int(readU16(bytes, cdOffset + 32))
                let localHeaderOffset = Int(readU32(bytes, cdOffset + 42))

                let nameStart = cdOffset + 46
                guard nameStart + nameLen <= bytes.count else { break }
                let name = String(bytes: bytes[nameStart..<(nameStart + nameLen)], encoding: .utf8) ?? ""
                cdOffset = nameStart + nameLen + extraLen + commentLen

                let lower = name.lowercased()
                if lower.hasSuffix("/") || lower.hasPrefix("__macosx") || !subExts.contains(where: { lower.hasSuffix($0) }) {
                    continue
                }
                guard uncompSize <= 8_000_000, localHeaderOffset + 30 <= bytes.count,
                      bytes[localHeaderOffset] == 0x50, bytes[localHeaderOffset + 1] == 0x4b,
                      bytes[localHeaderOffset + 2] == 0x03, bytes[localHeaderOffset + 3] == 0x04 else {
                    continue
                }
                let lNameLen = Int(readU16(bytes, localHeaderOffset + 26))
                let lExtraLen = Int(readU16(bytes, localHeaderOffset + 28))
                let dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen
                guard dataStart + compSize <= bytes.count else { continue }
                let entrySlice = Data(bytes[dataStart..<(dataStart + compSize)])
                let extracted: Data?
                if method == 0 {
                    extracted = entrySlice
                } else if method == 8 {
                    extracted = inflateRaw(entrySlice)
                } else {
                    extracted = nil
                }
                guard let content = extracted, content.count <= 8_000_000 else { continue }
                let isSrt = lower.hasSuffix(".srt")
                if let re = epRegex, re.firstMatch(in: name, options: [], range: NSRange(location: 0, length: name.utf16.count)) != nil {
                    if bestEp == nil || isSrt { bestEp = content }
                }
                if best == nil || (isSrt && !bestSrt) || (isSrt == bestSrt && content.count > (best?.count ?? 0)) {
                    best = content
                    bestSrt = isSrt
                }
            }
        }
        return bestEp ?? best
    }

    static func decodeSubtitleText(_ raw: Data) -> String {
        if raw.count >= 3 && raw[0] == 0xef && raw[1] == 0xbb && raw[2] == 0xbf {
            return String(decoding: raw.subdata(in: 3..<raw.count), as: UTF8.self)
        }
        if raw.count >= 2 && raw[0] == 0xff && raw[1] == 0xfe {
            return String(data: raw.subdata(in: 2..<raw.count), encoding: .utf16LittleEndian) ?? ""
        }
        if raw.count >= 2 && raw[0] == 0xfe && raw[1] == 0xff {
            return String(data: raw.subdata(in: 2..<raw.count), encoding: .utf16BigEndian) ?? ""
        }
        if let utf8 = String(data: raw, encoding: .utf8) {
            return utf8
        }
        return String(data: raw, encoding: .windowsCP1252) ?? String(decoding: raw, as: UTF8.self)
    }

    private static func readU16(_ b: [UInt8], _ o: Int) -> UInt16 {
        UInt16(b[o]) | (UInt16(b[o + 1]) << 8)
    }

    private static func readU32(_ b: [UInt8], _ o: Int) -> UInt32 {
        UInt32(b[o]) | (UInt32(b[o + 1]) << 8) | (UInt32(b[o + 2]) << 16) | (UInt32(b[o + 3]) << 24)
    }
}
