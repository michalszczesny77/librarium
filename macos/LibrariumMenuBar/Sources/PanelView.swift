import AppKit
import SwiftUI

struct PanelView: View {
    @EnvironmentObject private var model: AppModel
    @FocusState private var serverFieldFocused: Bool

    private let accentBlue = Color(red: 11.0 / 255.0, green: 103.0 / 255.0, blue: 208.0 / 255.0)

    var body: some View {
        ZStack {
            VStack(spacing: 0) {
                WebView(model: model)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                Divider()
                toolbar
            }
            if model.serverEditorVisible {
                serverEditor
            }
        }
        .frame(width: 420, height: 720)
        .background(Color(nsColor: .windowBackgroundColor))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .animation(.easeOut(duration: 0.16), value: model.serverEditorVisible)
        .onChange(of: model.serverEditorVisible) { _, visible in
            if visible {
                DispatchQueue.main.async {
                    serverFieldFocused = true
                }
            }
        }
    }

    // MARK: - Toolbar

    private var toolbar: some View {
        HStack(spacing: 2) {
            ToolbarIconButton(
                systemName: "arrow.clockwise",
                title: "Refresh",
                isLoading: model.isLoading
            ) {
                model.reload()
            }
            ToolbarIconButton(systemName: "safari", title: "Open in Browser") {
                model.openInBrowser()
            }
            Spacer(minLength: 0)
            ToolbarIconButton(systemName: "power", title: "Quit Librarium") {
                NSApp.terminate(nil)
            }
        }
        .padding(.horizontal, 8)
        .frame(height: 38)
        .background(.regularMaterial)
        .overlay {
            serverMenu
        }
    }

    private var serverMenu: some View {
        Menu {
            Toggle(
                "localhost:3001 (default)",
                isOn: Binding(
                    get: { model.isDefaultServerSelected },
                    set: { selected in
                        if selected { model.applyServer(AppModel.defaultBaseURLString) }
                    }
                )
            )
            Divider()
            Button {
                model.openServerEditor()
            } label: {
                Label("Custom address...", systemImage: "pencil")
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "globe")
                    .font(.system(size: 12, weight: .medium))
                Text(model.displayHost)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 170)
                Image(systemName: "chevron.down")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 10)
            .frame(height: 26)
            .background(Color.primary.opacity(0.06), in: Capsule())
            .contentShape(Capsule())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Librarium server")
        .accessibilityLabel("Librarium server: \(model.displayHost)")
    }

    // MARK: - Server address editor

    private var serverEditor: some View {
        ZStack {
            Color.black.opacity(0.32)
                .contentShape(Rectangle())
                .onTapGesture {
                    model.cancelServerEditor()
                }
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Image(systemName: "globe")
                        .font(.system(size: 13, weight: .semibold))
                    Text("Server address")
                        .font(.system(size: 14, weight: .semibold))
                }
                Text("By default Librarium connects to http://localhost:3001. You can also enter a LAN address or any custom http or https URL.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                TextField("http://localhost:3001", text: $model.serverDraft)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13, design: .monospaced))
                    .padding(.horizontal, 10)
                    .frame(height: 32)
                    .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(
                                serverFieldFocused ? accentBlue : Color.primary.opacity(0.12),
                                lineWidth: 1
                            )
                    )
                    .focused($serverFieldFocused)
                    .onSubmit {
                        model.applyServer(model.serverDraft)
                    }
                if let error = model.serverError {
                    Text(error)
                        .font(.system(size: 11))
                        .foregroundStyle(.red)
                }
                HStack(spacing: 6) {
                    Button("localhost:3001") {
                        model.serverDraft = AppModel.defaultBaseURLString
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    Spacer(minLength: 4)
                    Button("Cancel") {
                        model.cancelServerEditor()
                    }
                    .keyboardShortcut(.cancelAction)
                    Button("Connect") {
                        model.applyServer(model.serverDraft)
                    }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .tint(accentBlue)
                }
            }
            .padding(18)
            .frame(width: 356)
            .background(
                Color(nsColor: .windowBackgroundColor),
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.28), radius: 24, y: 10)
        }
    }
}

private struct ToolbarIconButton: View {
    let systemName: String
    let title: String
    var isLoading = false
    let action: () -> Void

    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            ZStack {
                if isLoading {
                    ProgressView()
                        .controlSize(.small)
                        .scaleEffect(0.7)
                } else {
                    Image(systemName: systemName)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.primary.opacity(0.82))
                }
            }
            .frame(width: 32, height: 28)
            .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(isHovering ? Color.primary.opacity(0.09) : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovering = hovering
        }
        .help(title)
        .accessibilityLabel(title)
    }
}
