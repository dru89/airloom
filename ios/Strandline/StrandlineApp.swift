import SwiftUI

@main
struct StrandlineApp: App {
  @Environment(\.scenePhase) private var scenePhase
  @State private var session: Session
  @State private var saves: SavesList

  init() {
    #if DEBUG
      let session = StubServer.sessionFromEnvironment() ?? Session()
    #else
      let session = Session()
    #endif
    self.session = session
    saves = SavesList(session: session)
  }

  var body: some Scene {
    WindowGroup {
      MainView()
        .environment(session)
        .environment(saves)
    }
    .onChange(of: scenePhase, initial: true) { _, phase in
      // A sign-in can end while the app is away.
      if phase == .active { Task { await session.refresh() } }
    }
  }
}
