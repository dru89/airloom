import SwiftUI

/// The sheet that saves a link from another app. Opening it again for a link that is saved already
/// changes that save.
struct NewSaveView: View {
  private enum Question {
    case discard, leftover(String)
  }

  private static let newsPlace = "news"

  @Bindable var form: NewSave
  let close: () -> Void

  /// Kept after the answer, so that the words don't vanish before the alert does.
  @State private var question: Question?
  @State private var isAsking = false

  var body: some View {
    NavigationStack {
      Group {
        if case .done(let words) = form.phase {
          ContentUnavailableView(words, systemImage: "checkmark.circle.fill")
            .background(Color(.systemGroupedBackground))
        } else {
          fields
        }
      }
      .navigationTitle(isSavedAlready ? "Edit save" : "Save link")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { buttons }
      .alert(alertTitle, isPresented: $isAsking, presenting: question, actions: answers)
    }
    .task { await form.check() }
    .onChange(of: form.phase) { _, phase in
      guard case .done(let words) = phase else { return }
      announce(words, priority: .high)
      Task {
        try? await Task.sleep(for: .seconds(1.2))
        close()
      }
    }
    .onChange(of: news) { _, news in
      if let news { announce(news, priority: .high) }
    }
  }

  private var fields: some View {
    ScrollViewReader { reader in
      Form {
        Section {
          VStack(alignment: .leading, spacing: 4) {
            Text(title)
              .font(.headline)
            if let domain = form.link.domain {
              Text(domain)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
          }
          .accessibilityElement(children: .combine)
        } footer: {
          if form.canSave || form.phase == .sending {
            Text(whoCanSee)
          } else if case .checking = form.known, form.isSignedIn, !form.isReadOnly {
            // Takes the place of the other words, so that nothing moves under someone who is typing.
            Text("Checking whether you’ve saved this…")
          }
        }
        if let news {
          Section {
            Label(news, systemImage: newsSymbol)
            if case .unsure = form.known, form.isSignedIn {
              Button("Try again") {
                Task { await form.check() }
              }
            }
          }
          .id(Self.newsPlace)
        }
        if form.takesWords {
          NoteSection(note: $form.note, footer: form.noteToReplace.map { "This replaces the note you saved before: “\($0)”" } ?? "")
          TagSection(tags: form.tags)
        }
      }
      .disabled(form.phase == .sending)
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: form.problem) { _, problem in
        // Save was pressed, perhaps from further down.
        if problem != nil { withAnimation { reader.scrollTo(Self.newsPlace) } }
      }
    }
  }

  @ToolbarContentBuilder
  private var buttons: some ToolbarContent {
    if !form.isDone {
      ToolbarItem(placement: .cancellationAction) {
        Button(form.takesWords ? "Cancel" : "Close") {
          if form.wouldLose { ask(.discard) } else { close() }
        }
        .keyboardShortcut(.cancelAction)
        .disabled(form.phase == .sending)
      }
      if form.phase == .sending {
        ToolbarItem(placement: .confirmationAction) {
          ProgressView()
            .accessibilityLabel("Saving")
        }
      } else if form.isSignedIn, !form.isReadOnly {
        ToolbarItem(placement: .confirmationAction) {
          Button("Save", action: finish)
            .keyboardShortcut(.return)
            .disabled(!form.canSave)
        }
      }
    }
  }

  // MARK: What to say

  private var isSavedAlready: Bool {
    if case .saved = form.known { true } else { false }
  }

  private var title: String {
    if case .saved(let save) = form.known { save.saverTitle ?? save.pageTitle ?? form.link.name } else { form.link.name }
  }

  /// A new save may publish the title that the browser gave, so it says so.
  private var whoCanSee: String {
    if isSavedAlready { return "Anyone can see it, with your note and tags." }
    return form.link.title == nil
      ? "When you save this, anyone can see it, with your note and tags."
      : "When you save this, anyone can see it, with its title, your note and your tags."
  }

  /// What someone needs to know before they save, if anything. The latest problem comes first.
  private var news: String? {
    if !form.isSignedIn {
      return form.hasEnded
        ? "Your sign-in has ended. Open Strandline and sign in again, then come back here."
        : "You’re signed out. Open Strandline and sign in, then come back here."
    }
    if form.isReadOnly { return "Strandline can’t save to this account yet. You can still look through what it has saved." }
    if let problem = form.problem { return problem }
    switch form.known {
    case .checking, .unsaved: return nil
    case .unsure(let why): return "Couldn’t check whether you’ve saved this. \(why)"
    case .savedElsewhere(let save):
      return "You saved this \(save.isOnSemble ? "on Semble" : "with another app"). You can save it on Strandline too."
    case .saved(let save):
      if form.workedAfterAll { return "Your first try worked, so this is saved. Press Save to keep what you’ve changed since." }
      let when = save.date.map { " on \($0.formatted(date: .abbreviated, time: .omitted))" } ?? ""
      return form.count > 1
        ? "You’ve saved this \(form.count) times. You can change the latest here, saved\(when)."
        : "You saved this\(when). You can change its note and tags here."
    }
  }

  private var newsSymbol: String {
    if !form.isSignedIn || form.isReadOnly { return "person.crop.circle.badge.exclamationmark" }
    if form.problem != nil { return "exclamationmark.circle" }
    if case .unsure = form.known { return "exclamationmark.circle" }
    return "bookmark.fill"
  }

  // MARK: Questions

  private func ask(_ question: Question) {
    self.question = question
    isAsking = true
  }

  private var alertTitle: String {
    switch question {
    case .discard: isSavedAlready ? "Discard your changes?" : "Discard your note and tags?"
    case .leftover(let tag): "Add the tag “\(tag)”?"
    case nil: ""
    }
  }

  @ViewBuilder
  private func answers(to question: Question) -> some View {
    switch question {
    case .discard:
      Button("Keep editing", role: .cancel) {}
      Button("Discard", role: .destructive, action: close)
    case .leftover:
      Button("Add and save") {
        form.tags.addTyped()
        save()
      }
      Button("Save without it") {
        form.tags.typed = ""
        save()
      }
      Button("Keep editing", role: .cancel) {}
    }
  }

  /// A tag that was typed and not added may be a search, or may be one someone thinks they added.
  private func finish() {
    if form.tags.isFinding { ask(.leftover(form.tags.typed.trimmed)) } else { save() }
  }

  private func save() {
    Task { await form.save() }
  }
}
