import SwiftUI

/// Has VoiceOver say something that changed on the screen without being asked for.
func announce(_ text: String, priority: AttributeScopes.AccessibilityAttributes.AnnouncementPriorityAttribute.AnnouncementPriority) {
  var announcement = AttributedString(text)
  announcement.accessibilitySpeechAnnouncementPriority = priority
  AccessibilityNotification.Announcement(announcement).post()
}
