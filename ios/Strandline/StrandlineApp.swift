import SwiftUI

@main
struct StrandlineApp: App {
  @Environment(\.scenePhase) private var scenePhase
  #if DEBUG
    @State private var session = StubServer.sessionFromEnvironment() ?? Session()
  #else
    @State private var session = Session()
  #endif

  var body: some Scene {
    WindowGroup {
      PopularView()
        .environment(session)
    }
    .onChange(of: scenePhase, initial: true) { _, phase in
      // A sign-in can end while the app is away.
      if phase == .active { Task { await session.refresh() } }
    }
  }
}
