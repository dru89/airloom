import AuthenticationServices

/// Opens an account's own sign-in page in the system's browser sheet.
final class SignInBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var session: ASWebAuthenticationSession?
  private var continuation: CheckedContinuation<URL, any Error>?

  /// Returns the address the browser comes back to. Throws `CancellationError` if the sheet is closed.
  func open(_ url: URL) async throws -> URL {
    try await withCheckedThrowingContinuation { continuation in
      self.continuation = continuation
      // The system may call back on any thread.
      let session = ASWebAuthenticationSession(
        url: url, callback: .https(host: SignInResult.host, path: SignInResult.path)
      ) { @Sendable returned, error in
        let result = returned.map(Result.success) ?? .failure(Self.reason(for: error))
        Task { @MainActor in self.finish(result) }
      }
      session.presentationContextProvider = self
      self.session = session
      if !session.start() { finish(.failure(SignInProblem.failed)) }
    }
  }

  private func finish(_ result: Result<URL, any Error>) {
    continuation?.resume(with: result)
    continuation = nil
    session = nil
  }

  /// The system uses the same code when someone closes the sheet and when this app isn't allowed the
  /// return address. Only the second comes with a reason.
  nonisolated private static func reason(for error: (any Error)?) -> any Error {
    guard let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin,
      error.userInfo[NSLocalizedFailureReasonErrorKey] == nil
    else { return SignInProblem.failed }
    return CancellationError()
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    return scene?.keyWindow ?? ASPresentationAnchor(windowScene: scene!)
  }
}
