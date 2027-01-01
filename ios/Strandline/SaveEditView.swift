import SwiftUI

/// Edits a save's note, tags, title and description, and removes it.
struct SaveEditView: View {
  private enum Question {
    case remove, discard, leftover(String)
  }

  @Bindable var edit: SaveEdit

  @Environment(Session.self) private var session
  @Environment(SavesList.self) private var list
  @Environment(\.dismiss) private var dismiss

  /// Kept after the answer, so that the words don't vanish before the alert does.
  @State private var question: Question?
  @State private var isAsking = false
  @State private var isSigningIn = false
  @FocusState private var isTypingTag: Bool

  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(alignment: .leading, spacing: 4) {
            Text(edit.save.title)
              .font(.headline)
            Text(subtitle)
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
          .accessibilityElement(children: .combine)
        } footer: {
          Text("Anyone can see all of this.")
        }

        if let problem = edit.problem {
          Section {
            Label(problem, systemImage: "exclamationmark.circle")
            if !session.isSignedIn {
              Button("Sign in again") { isSigningIn = true }
            }
          }
        }

        Section("Why keep it?") {
          TextField("Why keep it?", text: $edit.note, prompt: Text("Your note"), axis: .vertical)
            .lineLimit(3...)
            .accessibilityLabel("Why keep it?")  // a field of several lines doesn't say its own
        }
        tags
        Section("Title") {
          TextField("Title", text: $edit.title, prompt: Text(edit.save.pageTitle ?? "Your title"), axis: .vertical)
            .accessibilityLabel("Title")
        }
        // Often the page's own, copied by an app. There is nothing to change unless one did.
        if edit.save.saverDescription != nil {
          Section("Description") {
            TextField("Description", text: $edit.description, axis: .vertical)
              .lineLimit(2...)
              .accessibilityLabel("Description")
          }
        }
        Section {
          Button("Remove save", role: .destructive) { ask(.remove) }
        }
      }
      .disabled(edit.isBusy)
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle("Edit save")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            if edit.wouldLose { ask(.discard) } else { dismiss() }
          }
          .disabled(edit.isBusy)
        }
        ToolbarItem(placement: .confirmationAction) {
          if edit.isBusy {
            ProgressView()
          } else {
            Button("Save", action: finish)
          }
        }
      }
      .alert(alertTitle, isPresented: $isAsking, presenting: question, actions: answers) { question in
        if case .remove = question, let words = edit.removedToo {
          Text("This also deletes your \(words).")
        }
      }
    }
    .interactiveDismissDisabled(edit.wouldLose || edit.isBusy)
    .sheet(isPresented: $isSigningIn) { SignInView(session: session) }
    .onChange(of: session.isSignedIn) { _, isSignedIn in
      if isSignedIn { edit.problem = nil }
    }
    .onChange(of: edit.problem) { _, problem in
      if let problem { announce(problem, priority: .high) }
    }
  }

  private var subtitle: String {
    let saved = edit.save.date.map { "saved \($0.formatted(date: .abbreviated, time: .omitted))" }
    return [edit.save.domain, saved].compactMap(\.self).joined(separator: ", ")
  }

  private var tags: some View {
    Section("Tags") {
      TextField("Find or add a tag", text: $edit.newTag)
        .focused($isTypingTag)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .submitLabel(.done)
        .onSubmit {
          guard !edit.newTag.isEmpty else { return }
          edit.addTyped()
          isTypingTag = true
        }
        .onChange(of: edit.newTag) { _, typed in
          if typed.contains(",") { edit.addTyped() }
        }
      if !edit.shownTags.isEmpty || edit.addable != nil {
        Flow {
          if let new = edit.addable {
            Button { edit.addTyped() } label: { TagLabel(name: "+ Add “\(new)”") }
              .accessibilityLabel("Add the tag \(new)")
          }
          ForEach(edit.shownTags, id: \.self) { tag in
            let isChosen = edit.tags.contains(tag)
            Button { edit.toggle(tag) } label: { TagLabel(name: tag, count: edit.count(of: tag), isChosen: isChosen) }
              .accessibilityLabel(tag)
              .accessibilityValue(edit.count(of: tag).map { "On \($0) of your saves" } ?? "")
              .accessibilityAddTraits(isChosen ? .isSelected : [])
          }
          if edit.hiddenTags > 0 {
            Text("\(edit.hiddenTags) more")
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .padding(.vertical, 6)
          }
        }
        .buttonStyle(.borderless)
      }
    }
  }

  // MARK: Questions

  private func ask(_ question: Question) {
    self.question = question
    isAsking = true
  }

  private var alertTitle: String {
    switch question {
    case .remove: "Remove save?"
    case .discard: "Discard your changes?"
    case .leftover(let tag): "Add the tag “\(tag)”?"
    case nil: ""
    }
  }

  @ViewBuilder
  private func answers(to question: Question) -> some View {
    switch question {
    case .remove:
      Button("Keep it", role: .cancel) {}
      Button("Remove", role: .destructive) {
        Task { await list.remove(edit) }
      }
    case .discard:
      Button("Keep editing", role: .cancel) {}
      Button("Discard", role: .destructive) { dismiss() }
    case .leftover:
      Button("Add and save") {
        edit.addTyped()
        save()
      }
      Button("Save without it") {
        edit.newTag = ""
        save()
      }
      Button("Keep editing", role: .cancel) {}
    }
  }

  /// A tag that was typed and not added may be a search, or may be one someone thinks they added.
  private func finish() {
    let typed = edit.newTag.trimmingCharacters(in: .whitespacesAndNewlines)
    if typed.isEmpty { save() } else { ask(.leftover(typed)) }
  }

  private func save() {
    Task { await list.finish(edit) }
  }
}
