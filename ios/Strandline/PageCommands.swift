import SwiftUI

/// What the keyboard and the menu bar can do on the page that is showing.
struct PageActions {
  let refresh: () -> Void
  /// Nil if the page has no search.
  var search: (() -> Void)?
}

extension FocusedValues {
  @Entry var pageActions: PageActions?
}

struct PageCommands: Commands {
  @FocusedValue(\.pageActions) private var page

  var body: some Commands {
    CommandGroup(before: .toolbar) {
      Button("Search Your Saves", systemImage: "magnifyingglass") { page?.search?() }
        .keyboardShortcut("f")
        .disabled(page?.search == nil)
      Button("Refresh", systemImage: "arrow.clockwise") { page?.refresh() }
        .keyboardShortcut("r")
        .disabled(page == nil)
    }
  }
}

/// Answers Command-F. The system's search box takes that key before the menu bar's command can, and
/// then does nothing with it, so it needs a key command that goes first. SwiftUI has none.
@Observable
final class SearchKey: UIResponder, UIApplicationDelegate {
  /// Nil when there is nothing to search.
  @ObservationIgnored var search: (() -> Void)? {
    didSet { listen() }
  }
  @ObservationIgnored private weak var listener: UIViewController?

  private func listen() {
    let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }
    guard let root = windows.first?.rootViewController, root !== listener else { return }
    let key = UIKeyCommand(title: "Search Your Saves", action: #selector(startSearch), input: "f", modifierFlags: .command)
    key.wantsPriorityOverSystemBehavior = true
    root.addKeyCommand(key)
    listener = root
  }

  @objc private func startSearch() { search?() }
}
