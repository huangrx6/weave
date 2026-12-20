// swift scripts/qa/encode-board-recording.swift after qa-board-deepseek.mjs --real --sketch
import Foundation
import AVFoundation
import ImageIO
import CoreVideo

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(".qa/board-duet")
let frames = try FileManager.default.contentsOfDirectory(at: root.appendingPathComponent("frames"), includingPropertiesForKeys: nil)
    .filter { $0.pathExtension == "png" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
func load(_ url: URL) -> CGImage {
    CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithURL(url as CFURL, nil)!, 0, nil)!
}
let first = load(frames[0])
let width = first.width, height = first.height
// Optional short cut uses the same frames and visible test clock. Skip only
// idle intervals waiting for the artist or the first public answer.
let highlights = CommandLine.arguments.contains("--highlights")
var skips: [Range<Int>] = []
if highlights {
    let timing = try Data(contentsOf: root.appendingPathComponent("timing.json"))
    let report = try JSONSerialization.jsonObject(with: timing) as! [String: Any]
    if let rounds = report["rounds"] as? [[String: Any]] {
        for round in rounds {
            guard let firstText = round["text"] as? Int, let changes = round["changes"] as? [[String: Any]],
                  let lastExperiment = changes.compactMap({ $0["ms"] as? Int }).last(where: { $0 < firstText }) else { continue }
            let start = lastExperiment + 3200, end = firstText - 1600
            if end > start + 3000 { skips.append(start..<end) }
        }
    } else {
        let changes = report["changes"] as! [[String: Any]]
        if report["sourceTable"] != nil, changes.count > 1, let firstEdit = changes[1]["ms"] as? Int {
            let start = max(2200, (report["thinking"] as? Int ?? 0) + 800)
            if firstEdit - 900 > start { skips.append(start..<(firstEdit - 900)) }
        }
        let start = (changes.last!["ms"] as! Int) + 2600
        let end = (report["text"] as! Int) - 1500
        if end > start { skips.append(start..<end) }
        precondition(!skips.isEmpty && report["strike"] != nil)
    }
    print("Removed idle intervals in milliseconds", skips)
}
let output = root.appendingPathComponent(highlights ? "highlights.mp4" : "board.mp4")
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
        if skips.contains(where: { $0.contains(at) }) { return }
        let ms = Int64(at - skips.filter { $0.upperBound <= at }.reduce(0) { $0 + $1.count })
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
let preview = try await AVAssetImageGenerator(asset: movie).image(at: CMTime(value: 7, timescale: 1)).image
let dest = CGImageDestinationCreateWithURL(root.appendingPathComponent("check.png") as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(dest, preview, nil)
precondition(CGImageDestinationFinalize(dest))
let duration = try await movie.load(.duration)
print(width, height, "source frames", frames.count, "seconds", duration.seconds)
