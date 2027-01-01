import SwiftUI

struct PopularView: View {
  @Binding var sheet: AccountSheet?
  let isShown: Bool

  private static let shownLinks = 5
  private static let buildNumber =
    Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"

  @Environment(Session.self) private var session
  @Environment(\.horizontalSizeClass) private var sizeClass

  /// Nil until they have been loaded once.
  @State private var links: [PopularLink]?
  @State private var problem: String?

  var body: some View {
    NavigationStack {
      content
        .navigationTitle("Strandline")
        // At the far side of a wide window it would be nowhere near the list.
        .navigationBarTitleDisplayMode(sizeClass == .regular ? .inline : .automatic)
        .toolbar { AccountButton(sheet: $sheet) }
    }
    // Which links are marked depends on who is signed in.
    .task(id: session.visit) { await load() }
    .focusedSceneValue(\.pageActions, isShown && sheet == nil ? PageActions(refresh: { Task { await refresh() } }) : nil)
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
      .readableWidth()
      .refreshable { await refresh() }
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

  private func refresh() async {
    await session.refresh()
    await load()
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
