import Foundation

/// A text file's contents: the text, and whether it starts with a UTF-8 byte
/// order mark (kept so that saving writes one back).
public struct TextFile: Equatable, Sendable {
    public var text: String
    public var hasBOM: Bool

    private static let bom: [UInt8] = [0xEF, 0xBB, 0xBF]

    public init(text: String, hasBOM: Bool = false) {
        self.text = text
        self.hasBOM = hasBOM
    }

    /// Decodes UTF-8, falling back to Windows-1252 for older files.
    public init?(data: Data) {
        let hasBOM = data.starts(with: Self.bom)
        let body = hasBOM ? data.dropFirst(Self.bom.count) : data
        guard let text = String(data: body, encoding: .utf8) ?? String(data: body, encoding: .windowsCP1252) else { return nil }
        self.init(text: text, hasBOM: hasBOM)
    }

    public var data: Data {
        (hasBOM ? Data(Self.bom) : Data()) + Data(text.utf8)
    }
}
