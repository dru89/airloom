import SwiftUI

/// What the account button opens.
enum AccountSheet: Identifiable {
  case signIn, account
  var id: Self { self }
}

/// Opens the account someone is signed in to, or the sign-in form. Every tab has it.
struct AccountButton: ToolbarContent {
  @Binding var sheet: AccountSheet?

  @Environment(Session.self) private var session

  var body: some ToolbarContent {
    if session.isSignedIn {
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          sheet = .account
        } label: {
          if let account = session.account {
            Face(name: account.name, avatarUrl: account.avatarUrl)
          } else {
            Image(systemName: "person.crop.circle")
          }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(session.account.map { "Your account, \($0.name)" } ?? "Your account")
      }
      .sharedBackgroundVisibility(.hidden)
    } else {
      ToolbarItem(placement: .topBarTrailing) {
        Button("Sign in") { sheet = .signIn }
      }
    }
  }
}
