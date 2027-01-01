import SwiftUI

/// What the system opens when someone picks Strandline in the share sheet.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
  private var session: Session?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemGroupedBackground
    let content = UIHostingController(
      rootView: ShareView(
        read: { [weak self] in await self?.read() },
        // Swiping the sheet away would lose what was typed without asking.
        keepOpen: { [weak self] in self?.isModalInPresentation = $0 },
        close: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }))
    addChild(content)
    content.view.frame = view.bounds
    content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(content.view)
    content.didMove(toParent: self)

    // Someone may have gone to Strandline to sign in, and come back.
    NotificationCenter.default.addObserver(
      self, selector: #selector(cameBack), name: .NSExtensionHostDidBecomeActive, object: nil)
  }

  @objc private func cameBack() {
    session?.reread()
  }

  private func read() async -> NewSave? {
    let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    guard let link = await SharedLink(in: items) else { return nil }
    #if DEBUG
      let session = StubServer.session(toSave: link)
    #else
      let session = Session()
    #endif
    self.session = session
    return NewSave(link, session: session)
  }
}

/// Reads what was shared, then shows the form for it.
private struct ShareView: View {
  let read: () async -> NewSave?
  let keepOpen: (Bool) -> Void
  let close: () -> Void

  @State private var form: NewSave?
  @State private var isRead = false

  var body: some View {
    if let form {
      NewSaveView(form: form, close: close)
        .onChange(of: form.wouldLose || form.phase == .sending, initial: true) { _, isBusy in keepOpen(isBusy) }
    } else {
      NavigationStack {
        Group {
          if isRead {
            ContentUnavailableView("No link to save", systemImage: "link", description: Text("Strandline saves links to web pages."))
          } else {
            ProgressView()
          }
        }
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", action: close)
              .keyboardShortcut(.cancelAction)
          }
        }
      }
      .task {
        form = await read()
        isRead = true
      }
    }
  }
}
