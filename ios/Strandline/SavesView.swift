import SwiftUI

/// The signed-in account's saves. Signed out, it says what the page is for.
struct SavesView: View {
  @Binding var sheet: AccountSheet?
  let isShown: Bool
  let showPopular: () -> Void

  @Environment(Session.self) private var session
  @Environment(SavesList.self) private var list
  @Environment(SearchKey.self) private var searchKey
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.dynamicTypeSize) private var textSize

  @State private var isPickingTag = false
  @State private var width: CGFloat = 0
  @State private var isSearching = false
  @FocusState private var isTypingSearch: Bool

  private var hasTags: Bool { session.isSignedIn && !list.tags.isEmpty }
  private var tagsFitBeside: Bool { Width.fitsColumn(in: width, sizeClass: sizeClass, textSize: textSize) }

  var body: some View {
    @Bindable var list = list
    NavigationStack {
      Group {
        if session.isSignedIn {
          SavesListView(searchFitsInBar: Width.fitsSearch(in: width, sizeClass: sizeClass), isSearching: $isSearching, showPopular: showPopular)
            .searchFocused($isTypingSearch)
            .toolbar {
              if hasTags, !tagsFitBeside {
                ToolbarItem(placement: .topBarLeading) {
                  Button("Your tags", systemImage: "tag") { isPickingTag = true }
                }
              }
            }
        } else {
          signedOut
        }
      }
      .navigationTitle("Your saves")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { AccountButton(sheet: $sheet) }
      .inspector(isPresented: .constant(hasTags && tagsFitBeside)) {
        TagList(isBeside: true)
          .inspectorColumnWidth(280)
      }
      // The system leaves the space behind the bar white once there can be a column.
      .background(Color(.systemGroupedBackground), ignoresSafeAreaEdges: .all)
    }
    .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
    // These are out here so that an open editor outlives a sign-in that ends.
    .sheet(item: $list.editing) { SaveEditView(edit: $0) }
    .sheet(isPresented: $isPickingTag) { TagPicker() }
    .alert("Remove save?", isPresented: $list.isAskingToRemove, presenting: list.removal) { removal in
      Button("Keep it", role: .cancel) {}
      Button("Remove", role: .destructive) {
        Task { await list.remove(removal) }
      }
    } message: { removal in
      // A swipe can land on the wrong row, so this says which one it was.
      Text([removal.save.title, removal.removalWarning].compactMap(\.self).joined(separator: "\n\n"))
    }
    .onAppear { list.appear() }
    .onDisappear { list.disappear() }
    .onChange(of: session.isSignedIn) { isPickingTag = false }
    .onChange(of: tagsFitBeside) { isPickingTag = false }
    .focusedSceneValue(\.pageActions, actions)
    .onChange(of: actions != nil, initial: true) { searchKey.search = actions?.search }
  }

  /// None under a sheet, or on the other tab.
  private var actions: PageActions? {
    guard isShown, session.isSignedIn, sheet == nil, list.editing == nil, !list.isAskingToRemove, !isPickingTag else { return nil }
    return PageActions(
      refresh: { Task { await list.refresh() } },
      search: {
        isSearching = true
        isTypingSearch = true  // it can be open already, with the keyboard put away
      })
  }

  private var signedOut: some View {
    Form {
      if session.hasEnded {
        Section {
          Text("Your sign-in has ended.")
          Button("Sign in again") { sheet = .signIn }
        }
      }
      Section {
        Text("Keep links, with a note on why. Strandline stores them in your own account, where anyone can see them.")
        if !session.hasEnded {
          Button("Sign in") { sheet = .signIn }
        }
      }
    }
    .readableWidth()
  }
}

private struct SavesListView: View {
  let searchFitsInBar: Bool
  @Binding var isSearching: Bool
  let showPopular: () -> Void

  private static let narrowedPlace = "narrowed"

  @Environment(Session.self) private var session
  @Environment(SavesList.self) private var list
  @State private var place = Place<OwnSave.ID>()

  var body: some View {
    @Bindable var list = list
    List {
      if session.account?.canWrite == false {
        Section {
          Text("Strandline can’t save to this account yet. You can still look through what it has saved.")
        }
      }
      if let narrowed {
        Section {
          narrowed
            .id(Self.narrowedPlace)
          Button("Show all saves") { list.showAll() }
        }
      }
      if let problem = list.problem {
        Section {
          Text(problem)
          Button("Try again") {
            Task { await list.refresh() }
          }
        }
      }
      if let saves = list.saves {
        if saves.isEmpty {
          Section { nothing }
        }
        ForEach(SavePeriod.group(saves)) { period in
          Section(period.name) {
            ForEach(period.saves) { save in
              SaveRow(save: save)
                .onScrollVisibilityChange(threshold: 0.5) { place.see(save.id, $0) }
                .onDisappear { place.see(save.id, false) }
            }
          }
        }
        if list.hasMore { more }
      } else if list.problem == nil {
        Section {
          Loading(text: "Loading your saves…")
        }
      }
    }
    .readableWidth()
    .keepsPlace(place, among: list.saves?.map(\.id) ?? [], top: narrowed == nil ? list.saves?.first?.id : Self.narrowedPlace)
    .searchable(text: $list.text, isPresented: $isSearching, placement: searchFitsInBar ? .toolbar : .navigationBarDrawer(displayMode: .always), prompt: "Search your saves")
    .textInputAutocapitalization(.never)
    .autocorrectionDisabled()
    .refreshable { await list.refresh() }
    .onChange(of: list.problem) { _, problem in
      if let problem { announce(problem, priority: .high) }
    }
  }

  /// What the list is narrowed to, apart from the search, which shows in its box.
  private var narrowed: Text? {
    switch (list.narrowing.tag, list.narrowing.domain) {
    case (let tag?, let domain?): Text("Tagged \(Text(tag).bold()), from \(Text(domain).bold())")
    case (let tag?, nil): Text("Tagged \(Text(tag).bold())")
    case (nil, let domain?): Text("From \(Text(domain).bold())")
    case (nil, nil): nil
    }
  }

  @ViewBuilder
  private var nothing: some View {
    let narrowing = list.narrowing
    let from = narrowing.domain.map { " from \($0)" } ?? ""
    if !narrowing.search.isEmpty {
      Text("Nothing\(narrowing.tag == nil ? "" : " with this tag")\(from) matches “\(narrowing.search)”.")
    } else if narrowing.tag != nil {
      Text("You have no saves with this tag\(from).")
    } else if narrowing.domain != nil {
      Text("You have no saves\(from).")
    } else {
      Text("Nothing saved yet. Links you save on strandline.link show here.")
      Button("See what’s popular", action: showPopular)
    }
  }

  private var more: some View {
    Section {
      if let problem = list.moreProblem {
        Text(problem)
      }
      if list.isLoadingMore {
        Loading(text: "Loading more…")
      } else {
        Button(list.moreProblem == nil ? "Show more" : "Try again") { list.showMore() }
      }
    }
  }
}

private struct Loading: View {
  let text: String

  var body: some View {
    HStack(spacing: 12) {
      ProgressView()
      Text(text)
        .foregroundStyle(.secondary)
    }
    .accessibilityElement(children: .combine)
  }
}
