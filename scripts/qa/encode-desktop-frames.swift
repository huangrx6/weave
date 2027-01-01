// swift scripts/qa/encode-desktop-frames.swift .qa/<run>/frames .qa/<run>/desktop.mp4
// Each JPEG's numeric stem is the capture time in milliseconds.
import AVFoundation
import CoreGraphics
import CoreVideo
import ImageIO

struct EncodingError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

struct Frame {
    let time: Int64
    let url: URL

    func decode() throws -> CGImage {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            throw EncodingError("Cannot decode \(url.lastPathComponent)")
        }
        return image
    }
}

func frames(in directory: URL) throws -> [Frame] {
    let files = try FileManager.default.contentsOfDirectory(
        at: directory, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
    let frames = try files.filter { ["jpg", "jpeg"].contains($0.pathExtension.lowercased()) }
        .map { url -> Frame in
            guard let time = Int64(url.deletingPathExtension().lastPathComponent),
                  time >= 0, time <= Int64.max - 2000 else {
                throw EncodingError("Invalid millisecond timestamp in \(url.lastPathComponent)")
            }
            return Frame(time: time, url: url)
        }.sorted { $0.time < $1.time }
    guard !frames.isEmpty else { throw EncodingError("No JPEG frames found") }
    for (a, b) in zip(frames, frames.dropFirst()) where a.time == b.time {
        throw EncodingError("Duplicate capture time \(a.time) ms")
    }
    return frames
}

func makeSample(_ image: CGImage, at time: Int64, duration: Int64) throws -> CMSampleBuffer {
    let width = image.width & ~1, height = image.height & ~1
    let bounds = CGRect(x: 0, y: 0, width: width, height: height)
    var buffer: CVPixelBuffer?
    let options = [kCVPixelBufferCGBitmapContextCompatibilityKey: true] as CFDictionary
    guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, options, &buffer) == kCVReturnSuccess,
          let buffer, CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else {
        throw EncodingError("Cannot allocate or lock frame buffer")
    }
    do {
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let format = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue
        guard let rgb = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height,
                                      bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                                      space: rgb, bitmapInfo: format),
              let cropped = image.cropping(to: bounds) else {
            throw EncodingError("Cannot draw frame at \(time) ms")
        }
        context.draw(cropped, in: bounds)
    }
    var format: CMVideoFormatDescription?
    var timing = CMSampleTimingInfo(duration: CMTime(value: duration, timescale: 1000),
                                    presentationTimeStamp: CMTime(value: time, timescale: 1000),
                                    decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    guard CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: buffer,
                                                       formatDescriptionOut: &format) == noErr,
          let format,
          CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: buffer, formatDescription: format,
                                                   sampleTiming: &timing, sampleBufferOut: &sample) == noErr,
          let sample else { throw EncodingError("Cannot timestamp frame at \(time) ms") }
    return sample
}

func encode(_ frames: [Frame], to output: URL) throws {
    let first = try frames[0].decode()
    let width = first.width & ~1, height = first.height & ~1
    guard width > 0, height > 0 else { throw EncodingError("Frames must be at least 2 × 2 pixels") }
    let settings: [String: Any] = [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: width,
        AVVideoHeightKey: height,
        AVVideoCompressionPropertiesKey: [
            AVVideoAverageBitRateKey: max(1_500_000, width * height * 4),
            AVVideoAllowFrameReorderingKey: false
        ]
    ]
    let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    input.mediaTimeScale = 1000
    writer.movieTimeScale = 1000
    guard writer.canAdd(input) else { throw EncodingError("H.264 encoder unavailable") }
    writer.add(input)
    guard writer.startWriting() else { throw writer.error ?? EncodingError("Cannot start encoding") }
    defer { if writer.status == .writing { writer.cancelWriting() } }
    writer.startSession(atSourceTime: .zero)
    let start = frames[0].time
    let end = frames[frames.count - 1].time + 2000
    for (index, frame) in frames.enumerated() {
        let next = index + 1 < frames.count ? frames[index + 1].time : end
        let deadline = ProcessInfo.processInfo.systemUptime + 60
        while !input.isReadyForMoreMediaData {
            guard writer.status == .writing, ProcessInfo.processInfo.systemUptime < deadline else {
                throw writer.error ?? EncodingError("Encoder stalled at \(frame.url.lastPathComponent)")
            }
            Thread.sleep(forTimeInterval: 0.005)
        }
        try autoreleasepool {
            let image = try index == 0 ? first : frame.decode()
            guard image.width == first.width, image.height == first.height else {
                throw EncodingError("Frame size changed at \(frame.url.lastPathComponent)")
            }
            let sample = try makeSample(image, at: frame.time - start, duration: next - frame.time)
            guard input.append(sample) else { throw writer.error ?? EncodingError("Cannot append frame \(index)") }
        }
    }
    writer.endSession(atSourceTime: CMTime(value: end - start, timescale: 1000))
    input.markAsFinished()
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    guard done.wait(timeout: .now() + 60) == .success, writer.status == .completed else {
        throw writer.error ?? EncodingError("Cannot finish MP4")
    }
    print("\(frames.count) frames, \(width) × \(height), \(end - start) ms")
}

do {
    guard CommandLine.arguments.count == 3 else {
        throw EncodingError("Usage: encode-desktop-frames.swift FRAMES_DIRECTORY OUTPUT.mp4")
    }
    let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let output = URL(fileURLWithPath: CommandLine.arguments[2])
    guard output.pathExtension.lowercased() == "mp4", !FileManager.default.fileExists(atPath: output.path) else {
        throw EncodingError("Choose a new .mp4 output path")
    }
    try encode(frames(in: directory), to: output)
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
