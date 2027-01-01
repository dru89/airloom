import SwiftUI

/// Asks for a handle and signs that account in. Closes itself when that works.
struct SignInView: View {
  let session: Session

  @Environment(\.dismiss) private var dismiss

  @State private var suggestions: Suggestions
  @State private var message: String?
  @State private var signingIn: Task<Void, Never>?
  @FocusState private var isTyping: Bool

  init(session: Session) {
    self.session = session
    suggestions = Suggestions(session: session)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Your Bluesky handle", text: Binding(get: { suggestions.text }, set: suggestions.type), prompt: Text("you.bsky.social"))
            .focused($isTyping)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.continue)
            .onSubmit(signIn)
            .disabled(signingIn != nil)
          ForEach(suggestions.shown) { account in
            SuggestionRow(account: account) { suggestions.choose(account) }
          }
        } header: {
          Text("Your Bluesky handle")
        }

        if let message {
          Section {
            Label(message, systemImage: "exclamationmark.circle")
          }
        }

        Section {
          Button(action: signIn) {
            Text(signingIn == nil ? "Continue" : "Opening your server…")
              .frame(maxWidth: .infinity)
          }
          .disabled(suggestions.handle.isEmpty || signingIn != nil)
        } footer: {
          Text("You’ll enter your password on your account’s own server, and Strandline never sees it. You can use any atproto account.")
        }

        Section {
          PrivacyLink()
        }
      }
      .navigationTitle("Sign in")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            signingIn?.cancel()
            suggestions.dismiss()
            dismiss()
          }
          .keyboardShortcut(.cancelAction)
        }
      }
    }
    .presentationSizing(.form)
    .interactiveDismissDisabled(signingIn != nil)
    .onAppear { isTyping = true }
    .onDisappear { suggestions.dismiss() }
  }

  private func signIn() {
    guard !suggestions.handle.isEmpty, signingIn == nil else { return }
    isTyping = false
    suggestions.dismiss()
    message = nil
    signingIn = Task {
      do {
        try await session.signIn(as: suggestions.handle)
        dismiss()
      } catch is CancellationError {
        // They closed the browser, or said no on their server. They know that already.
      } catch let error as URLError where error.code == .cancelled {
        // They pressed Cancel here.
      } catch {
        message = error.localizedDescription
        announce(error.localizedDescription, priority: .high)
      }
      signingIn = nil
    }
  }
}

struct PrivacyLink: View {
  var body: some View {
    Link("What Strandline keeps", destination: API.site.appending(path: "privacy"))
  }
}

private struct SuggestionRow: View {
  let account: AccountSuggestion
  let choose: () -> Void

  var body: some View {
    Button(action: choose) {
      HStack(spacing: 12) {
        Face(name: account.handle, avatarUrl: account.avatarUrl)
        VStack(alignment: .leading) {
          if let name = account.displayName {
            Text(name)
              .foregroundStyle(Color.primary)
            HandleText(handle: account.handle)
              .font(.subheadline)
              .foregroundStyle(Color.secondary)
          } else {
            HandleText(handle: account.handle)
              .foregroundStyle(Color.primary)
          }
        }
      }
    }
    .accessibilityHint("Fills in this handle")
  }
}
