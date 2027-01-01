import SwiftUI

struct PopularView: View {
  private enum Sheet: Identifiable {
    case signIn, account
    var id: Self { self }
  }

  private static let shownLinks = 5
  private static let buildNumber =
    Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"

  @Environment(Session.self) private var session

  /// Nil until they have been loaded once.
  @State private var links: [PopularLink]?
  @State private var problem: String?
  @State private var sheet: Sheet?

  var body: some View {
    NavigationStack {
      content
        .navigationTitle("Strandline")
        .toolbar { accountButton }
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .signIn: SignInView()
      case .account: AccountView()
      }
    }
    // Which links are marked depends on who is signed in.
    .task(id: session.isSignedIn) { await load() }
  }

  @ToolbarContentBuilder
  private var accountButton: some ToolbarContent {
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

  @ViewBuilder
  private var content: some View {
    if let links {
      List {
        if session.hasEnded {
          Section {
            Text("Your sign-in has ended.")
            Button("Sign in again") { sheet = .signIn }
          }
        }
        if let problem {
          Section {
            Text(problem)
            Button("Try again") {
              Task { await load() }
            }
          }
        }
        Section {
          if links.isEmpty {
            Text("No popular links right now")
          }
          ForEach(links.prefix(Self.shownLinks)) { link in
            PopularRow(link: link, isSaved: session.isSignedIn && link.savedByYou)
          }
        } header: {
          Text("Popular")
        } footer: {
          Text("Build \(Self.buildNumber)")
        }
      }
      .refreshable {
        await session.refresh()
        await load()
      }
    } else if let problem {
      ContentUnavailableView {
        Label("Couldn’t load popular links", systemImage: "exclamationmark.triangle")
      } description: {
        Text(problem)
      } actions: {
        Button("Try again") {
          Task { await load() }
        }
      }
    } else {
      ProgressView("Loading popular links…")
    }
  }

  private func load() async {
    do {
      let answer: PopularResponse = try await session.get("/api/popular")
      links = answer.links
      problem = nil
    } catch {
      // Signing in or out starts this again, and cancels the one before.
      if !Task.isCancelled { problem = error.localizedDescription }
    }
  }
}

private struct PopularRow: View {
  let link: PopularLink
  let isSaved: Bool

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(link.pageTitle ?? link.url)
        .font(.headline)
        .lineLimit(textSize.isAccessibilitySize ? nil : 3)
      Text("\(URL(string: link.url)?.host() ?? link.url) · \(link.savers.count) savers")
        .font(.subheadline)
        .foregroundStyle(.secondary)
      if isSaved {
        // A Label would line its text, and the line under the row, up with other rows' icons.
        Text("\(Image(systemName: "checkmark.circle.fill")) Saved by you")
          .accessibilityLabel("Saved by you")
          .font(.subheadline)
          .foregroundStyle(.tint)
      }
    }
    .accessibilityElement(children: .combine)
  }
}
