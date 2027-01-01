import SwiftUI

struct PopularView: View {
  private enum Phase {
    case loading
    case loaded([PopularLink])
    case failed(String)
  }

  private static let shownLinks = 5
  private static let buildNumber =
    Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"

  @State private var phase = Phase.loading

  var body: some View {
    NavigationStack {
      content
        .navigationTitle("Strandline")
    }
    .task { await load() }
  }

  @ViewBuilder
  private var content: some View {
    switch phase {
    case .loading:
      ProgressView("Loading popular links…")
    case .loaded(let links) where links.isEmpty:
      ContentUnavailableView("No popular links right now", systemImage: "link")
    case .loaded(let links):
      List {
        Section {
          ForEach(links.prefix(Self.shownLinks)) { link in
            PopularRow(link: link)
          }
        } header: {
          Text("Popular")
        } footer: {
          Text("Build \(Self.buildNumber)")
        }
      }
    case .failed(let message):
      ContentUnavailableView {
        Label("Couldn’t load popular links", systemImage: "exclamationmark.triangle")
      } description: {
        Text(message)
      } actions: {
        Button("Try again") {
          Task { await load() }
        }
      }
    }
  }

  private func load() async {
    phase = .loading
    do {
      phase = .loaded(try await fetchPopular())
    } catch {
      phase = .failed(error.localizedDescription)
    }
  }
}

private struct PopularRow: View {
  let link: PopularLink

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(link.pageTitle ?? link.url)
        .font(.headline)
        .lineLimit(3)
      Text("\(URL(string: link.url)?.host() ?? link.url) · \(link.savers.count) savers")
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }
  }
}
