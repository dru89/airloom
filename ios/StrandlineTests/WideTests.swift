import SwiftUI
import Testing

@testable import Strandline

struct WideTests {
  // MARK: Width

  @Test(arguments: [
    (744.0, UserInterfaceSizeClass.regular, DynamicTypeSize.large, true),  // the smallest iPad, upright
    (1210, .regular, .large, true),
    (1210, .compact, .large, false),
    (600, .regular, .large, false),
    (834, .regular, .accessibility1, false),
    (1210, .regular, .accessibility5, true),
  ])
  func hasRoomForAColumn(width: Double, sizeClass: UserInterfaceSizeClass, textSize: DynamicTypeSize, fits: Bool) {
    #expect(Width.fitsColumn(in: width, sizeClass: sizeClass, textSize: textSize) == fits)
  }

  @Test func putsSearchInTheBarOnlyWhenItFits() {
    #expect(Width.fitsSearch(in: 1133, sizeClass: .regular))
    #expect(!Width.fitsSearch(in: 834, sizeClass: .regular))
    #expect(!Width.fitsSearch(in: 1133, sizeClass: .compact))
  }

  @Test func addsSpaceOnlyPastAReadableWidth() {
    #expect(Width.margin(in: 402, readable: 720) == 0)
    #expect(Width.margin(in: 720, readable: 720) == 0)
    #expect(Width.margin(in: 920, readable: 720) == 100)
  }

  // MARK: Place

  @Test func keepsTheFirstRowInView() {
    let place = Place<Int>()
    for row in [5, 3, 4, 2] { place.see(row, true) }
    place.see(2, false)
    #expect(place.keep(among: Array(1...9)) == 3)
  }

  @Test func rowsThatMoveDuringAResizeDoNotChangeThePlace() {
    let place = Place<Int>()
    place.see(3, true)
    #expect(place.keep(among: Array(1...9)) == 3)
    place.see(3, false)
    place.see(7, true)
    #expect(place.keep(among: Array(1...9)) == 3)
    place.letGo()
    #expect(place.keep(among: Array(1...9)) == 7)
  }

  @Test func anEmptyListHasNoPlace() {
    #expect(Place<Int>().keep(among: []) == nil)
  }
}
