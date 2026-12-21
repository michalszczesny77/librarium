import SwiftUI

@main
struct LibrariumApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        MenuBarExtra("Librarium", systemImage: "books.vertical.fill") {
            PanelView()
                .environmentObject(model)
        }
        .menuBarExtraStyle(.window)
    }
}
