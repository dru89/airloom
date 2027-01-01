import SwiftUI

/// Says who is signed in, and signs them out.
struct AccountView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section {
          if let account = session.account {
            HStack(spacing: 12) {
              Face(name: account.name, avatarUrl: account.avatarUrl, size: 48)
              HandleText(handle: account.name)
                .font(.headline)
            }
          } else {
            Text("You’re signed in. Your handle will show here once Strandline answers.")
          }
        }
        Section {
          PrivacyLink()
        }
        Section {
          Button("Sign out", role: .destructive) {
            Task { await session.signOut() }
            dismiss()
          }
        }
      }
      .navigationTitle("Your account")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { dismiss() }
            .keyboardShortcut(.cancelAction)
        }
      }
    }
    .presentationSizing(.form)
    .task { await session.refresh() }
    .onChange(of: session.isSignedIn) { _, isSignedIn in
      if !isSignedIn { dismiss() }
    }
  }
}
