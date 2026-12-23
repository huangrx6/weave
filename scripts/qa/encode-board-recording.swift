// swift scripts/qa/encode-board-recording.swift .qa/board-real-…
import Foundation
import AVFoundation
import ImageIO
import CoreVideo

precondition(CommandLine.arguments.count == 2)
let folder = CommandLine.arguments[1]
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(folder)
let frames = try FileManager.default.contentsOfDirectory(at: root.appendingPathComponent("frames"), includingPropertiesForKeys: nil)
    .filter { $0.pathExtension == "png" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
func load(_ url: URL) -> CGImage {
    CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithURL(url as CFURL, nil)!, 0, nil)!
}
precondition(!frames.isEmpty)
let first = load(frames[0])
let width = first.width, height = first.height
let output = root.appendingPathComponent("board.mp4")
let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 3500000, AVVideoMaxKeyFrameIntervalKey: 25]
])
let attr: [String: Any] = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height]
let adapter = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: attr)
writer.add(video)
precondition(writer.startWriting())
writer.startSession(atSourceTime: .zero)
for frame in frames {
    autoreleasepool {
        let at = Int(frame.deletingPathExtension().lastPathComponent)!
        let ms = Int64(at)
        let image = load(frame)
        while !video.isReadyForMoreMediaData {
            precondition(writer.status == .writing)
            Thread.sleep(forTimeInterval: 0.01)
        }
        var pixel: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, adapter.pixelBufferPool!, &pixel)
        let buf = pixel!
        CVPixelBufferLockBaseAddress(buf, [])
        let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buf), width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(buf), space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue)!
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        CVPixelBufferUnlockBaseAddress(buf, [])
        precondition(adapter.append(buf, withPresentationTime: CMTime(value: ms, timescale: 1000)))
    }
}
video.markAsFinished()
let sem = DispatchSemaphore(value: 0)
writer.finishWriting { sem.signal() }
sem.wait()
precondition(writer.status == .completed)
let movie = AVURLAsset(url: output)
let duration = try await movie.load(.duration)
print(width, height, "source frames", frames.count, "seconds", duration.seconds)
