import Foundation
import Observation

/// What is in the sign-in form's field, and the accounts it may be the start of.
///
/// Requests go on while someone types, and run to the end. Each has a number, so that an answer never
/// replaces one to a later request.
@Observable
final class Suggestions {
  /// How long to wait for things. Tests wait less.
  struct Pauses {
    /// The least time between requests.
    var asking = Duration.milliseconds(150)
    /// Before saying how many accounts there are, in case someone is still typing.
    var saying = Duration.seconds(1)
  }

  private(set) var text = ""
  private var found: [AccountSuggestion] = []

  /// The text without the @ some people start with, or the space a keyboard can leave at the end.
  var handle: String {
    String(text.trimmingCharacters(in: .whitespacesAndNewlines).trimmingPrefix("@"))
  }

  /// The accounts to offer. A handle typed in full needs no help.
  var shown: [AccountSuggestion] {
    found.contains { $0.handle == handle.lowercased() } ? [] : found
  }

  private let session: Session
  private let pauses: Pauses
  private let say: (String) -> Void
  @ObservationIgnored private var askedAt: ContinuousClock.Instant?
  /// The number of the newest request, and of the newest one that needs no answer any more.
  @ObservationIgnored private var asked = 0
  @ObservationIgnored private var settled = 0
  /// The next request, until it is due.
  @ObservationIgnored private var waiting: Task<Void, Never>?
  @ObservationIgnored private var saying: Task<Void, Never>?

  init(session: Session, pauses: Pauses = Pauses(), say: @escaping (String) -> Void = { announce($0, priority: .low) }) {
    self.session = session
    self.pauses = pauses
    self.say = say
  }

  /// Call when someone changes the text.
  func type(_ new: String) {
    let old = handle
    text = new
    guard handle != old else { return }
    saying?.cancel()
    if handle.isEmpty { dismiss() } else { askWhenDue() }
  }

  func choose(_ account: AccountSuggestion) {
    text = account.handle
    dismiss()
  }

  /// Takes the list away until someone types again. Answers still to come don't bring it back.
  func dismiss() {
    waiting?.cancel()
    waiting = nil
    saying?.cancel()
    settled = asked
    found = []
  }

  private func askWhenDue() {
    // One that is waiting already will ask for the text as it is by then.
    guard waiting == nil else { return }
    guard let due = askedAt?.advanced(by: pauses.asking), due > .now else { return ask() }
    waiting = Task {
      try? await Task.sleep(until: due)
      if Task.isCancelled { return }
      waiting = nil
      ask()
    }
  }

  private func ask() {
    askedAt = .now
    asked += 1
    Task { [asked, handle] in
      // Suggestions are only a help, so when they fail there are none.
      let answer: SuggestionsResponse? = try? await session.get("/api/suggestions", query: ["q": handle])
      show(answer?.accounts ?? [], for: asked)
    }
  }

  private func show(_ accounts: [AccountSuggestion], for number: Int) {
    guard number > settled else { return }
    settled = number
    found = accounts
    // Only the answer for the final text is worth hearing about.
    if number == asked, waiting == nil { sayHowMany() }
  }

  private func sayHowMany() {
    saying = Task {
      try? await Task.sleep(for: pauses.saying)
      if !Task.isCancelled, !shown.isEmpty { say("\(shown.count) suggested") }
    }
  }
}
