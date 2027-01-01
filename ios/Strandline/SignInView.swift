import SwiftUI

/// Asks for a handle and signs that account in. Closes itself when that works.
struct SignInView: View {
  /// How long to wait for another key before asking for suggestions.
  private static let pause = Duration.milliseconds(150)

  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss

  @State private var handle = ""
  @State private var found: [AccountSuggestion] = []
  @State private var message: String?
  @State private var signingIn: Task<Void, Never>?
  @FocusState private var isTyping: Bool

  /// Without the @ some people start with, or the space a keyboard can leave at the end.
  private var typed: String {
    String(handle.trimmingCharacters(in: .whitespacesAndNewlines).trimmingPrefix("@"))
  }

  /// A handle typed in full needs no help, and neither does one chosen from the list.
  private var isComplete: Bool {
    found.contains { $0.handle == typed.lowercased() }
  }

  private var shown: [AccountSuggestion] {
    typed.isEmpty || isComplete ? [] : found
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Your Bluesky handle", text: $handle, prompt: Text("you.bsky.social"))
            .focused($isTyping)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.continue)
            .onSubmit(signIn)
            .disabled(signingIn != nil)
          ForEach(shown) { account in
            SuggestionRow(account: account) { handle = account.handle }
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
          .disabled(typed.isEmpty || signingIn != nil)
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
            dismiss()
          }
        }
      }
    }
    .interactiveDismissDisabled(signingIn != nil)
    .onAppear { isTyping = true }
    .task(id: typed) { await suggest() }
  }

  private func suggest() async {
    if typed.isEmpty { found = [] }
    guard !typed.isEmpty, !isComplete else { return }
    try? await Task.sleep(for: Self.pause)
    if Task.isCancelled { return }
    // Suggestions are only a help, so when they fail there are none.
    let answer: SuggestionsResponse? = try? await session.get("/api/suggestions", query: ["q": typed])
    if Task.isCancelled || signingIn != nil { return }
    found = answer?.accounts ?? []
    if !shown.isEmpty { announce("\(shown.count) suggested", priority: .low) }
  }

  private func signIn() {
    guard !typed.isEmpty, signingIn == nil else { return }
    isTyping = false
    found = []
    message = nil
    signingIn = Task {
      do {
        try await session.signIn(as: typed)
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

  private func announce(_ text: String, priority: AttributeScopes.AccessibilityAttributes.AnnouncementPriorityAttribute.AnnouncementPriority) {
    var announcement = AttributedString(text)
    announcement.accessibilitySpeechAnnouncementPriority = priority
    AccessibilityNotification.Announcement(announcement).post()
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
