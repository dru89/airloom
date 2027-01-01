import SwiftUI

/// The app's tabs, and the account sheets that open from any of them.
struct MainView: View {
  enum Page { case popular, saves }

  @Environment(Session.self) private var session
  @State private var page = Page.popular
  @State private var sheet: AccountSheet?

  var body: some View {
    TabView(selection: $page) {
      Tab("Popular", systemImage: "chart.bar.fill", value: .popular) {
        PopularView(sheet: $sheet, isShown: page == .popular)
      }
      Tab("Your saves", systemImage: "bookmark.fill", value: .saves) {
        SavesView(sheet: $sheet, isShown: page == .saves) { page = .popular }
      }
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .signIn: SignInView(session: session)
      case .account: AccountView()
      }
    }
  }
}
