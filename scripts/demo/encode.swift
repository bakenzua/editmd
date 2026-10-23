import AVFoundation
import AppKit

// Encodes a recorded demo as H.264, each frame shown for as long as
// frames.json says, so no ffmpeg is needed.
//
//   swift scripts/demo/encode.swift DIR OUT.mp4
//
// DIR/frames.json lists the PNGs (relative to DIR) with their durations in ms.
let dir = URL(filePath: CommandLine.arguments[1], directoryHint: .isDirectory)
let out = URL(filePath: CommandLine.arguments[2])
struct Frame: Decodable { let file: String; let ms: Int }
let frames = try JSONDecoder().decode([Frame].self, from: Data(contentsOf: dir.appending(path: "frames.json")))
let first = NSImage(contentsOf: dir.appending(path: frames[0].file))!.representations[0]
let (width, height) = (first.pixelsWide, first.pixelsHigh)
try? FileManager.default.removeItem(at: out)
let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 6_000_000],
])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
])
writer.add(input)
writer.startWriting()
writer.startSession(atSourceTime: .zero)
var t = 0
func append(_ image: CGImage, at ms: Int) {
    var buffer: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &buffer)
    CVPixelBufferLockBaseAddress(buffer!, [])
    let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer!), width: width, height: height, bitsPerComponent: 8,
                            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer!), space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    CVPixelBufferUnlockBaseAddress(buffer!, [])
    while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.01) }
    adaptor.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(ms), timescale: 1000))
}
for frame in frames {
    let image = NSImage(contentsOf: dir.appending(path: frame.file))!.cgImage(forProposedRect: nil, context: nil, hints: nil)!
    append(image, at: t)
    t += frame.ms
}
input.markAsFinished()
// Ending here gives the last frame its full duration.
writer.endSession(atSourceTime: CMTime(value: CMTimeValue(t), timescale: 1000))
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
guard writer.status == .completed else {
    FileHandle.standardError.write(Data("encode: \(String(describing: writer.error))\n".utf8))
    exit(1)
}
