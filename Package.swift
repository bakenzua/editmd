// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "editmd",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "EditmdCore", path: "Sources/EditmdCore"),
        .executableTarget(
            name: "editmd",
            dependencies: ["EditmdCore"],
            path: "Sources/editmd",
            linkerSettings: [.linkedFramework("WebKit")]
        ),
        .testTarget(name: "EditmdCoreTests", dependencies: ["EditmdCore"], path: "Tests/EditmdCoreTests"),
    ]
)
