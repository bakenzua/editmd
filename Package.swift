// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "editmd",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "editmd",
            path: "Sources/editmd",
            linkerSettings: [.linkedFramework("WebKit")]
        ),
    ]
)
