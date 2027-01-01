import SwiftUI

@main
struct StrandlineApp: App {
  @UIApplicationDelegateAdaptor private var searchKey: SearchKey
  @Environment(\.scenePhase) private var scenePhase
  @State private var session: Session
  @State private var saves: SavesList

  init() {
    #if DEBUG
      let session = StubServer.sessionFromEnvironment() ?? Session(openBrowser: SignInBrowser().open)
    #else
      let session = Session(openBrowser: SignInBrowser().open)
    #endif
    self.session = session
    saves = SavesList(session: session)
  }

  var body: some Scene {
    WindowGroup {
      MainView()
        .environment(session)
        .environment(saves)
        .environment(searchKey)
    }
    .commands { PageCommands() }
    .onChange(of: scenePhase, initial: true) { _, phase in
      guard phase == .active else { return }
      // While the app was away, the share extension may have saved something, or found that the sign-in
      // has ended.
      session.reread()
      saves.comeBack()
      Task { await session.refresh() }
    }
  }
}
