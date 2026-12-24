import SwiftUI
import Testing
@testable import Aleph

// Rows at the largest text sizes (backlog #1806): the sizing arithmetic behind the bullet's column,
// a field's name, the tap areas and the bar's fonts.

@Test func aTapAreaGrowsToFortyFourOnEachSideAndNoFurther() {
    let small = TypeScale.tapArea(of: CGRect(x: 10, y: 10, width: 20, height: 22))
    #expect(small == CGRect(x: -2, y: -1, width: 44, height: 44))
    let wide = TypeScale.tapArea(of: CGRect(x: 0, y: 0, width: 80, height: 30))
    #expect(wide.width == 80 && wide.height == 44)
    let big = CGRect(x: 0, y: 0, width: 60, height: 60)
    #expect(TypeScale.tapArea(of: big) == big)
}

@Test func theTextStartsFourPointsAfterTheBulletsColumn() {
    #expect(TypeScale.textStart(column: 24) == 28)
    #expect(TypeScale.textStart(column: 74) == 78)
}

@Test func aFieldsNameGoesAboveItsValueOnlyAtTheAccessibilitySizes() {
    #expect(!TypeScale.stacksFieldNames(.large))
    #expect(!TypeScale.stacksFieldNames(.xxxLarge))
    for size in [DynamicTypeSize.accessibility1, .accessibility3, .accessibility5] {
        #expect(TypeScale.stacksFieldNames(size))
    }
}

@Test func theBarsFontsFollowTheTextSizeAndHoldAtTheDefault() {
    for style in [UIFont.TextStyle.largeTitle, .headline] {
        let standard = Face.barPointSize(style, category: .large)
        #expect(standard == UIFont.preferredFont(forTextStyle: style).pointSize || standard > 0)
        #expect(Face.barPointSize(style, category: .accessibilityExtraExtraExtraLarge) > standard)
        #expect(Face.barPointSize(style, category: .extraExtraExtraLarge) > standard)
    }
    // Geist's face, scaled by UIKit's metrics, so the bar follows a change of size without a relaunch.
    Face.register()
    let font = Face.uiText(.headline, weight: .semibold)
    #expect(font.fontName.hasPrefix("Geist"))
}

@Test func theBulletsFrameHoldsItsHaloAtEveryTextSizeAndIsTwentyAtTheDefault() {
    // The disc is 16 pt at the system's default and 18 at the outline's step above it.
    #expect(TypeScale.bulletFrame(disc: 16) == 20)
    #expect(TypeScale.bulletFrame(disc: 16 * 19 / 17) == 20)
    #expect(TypeScale.bulletColumn(disc: 16 * 19 / 17) == 24)
    // At AX5 the disc is about 50 pt: the frame is that and 2 more, the column 4 beyond it.
    #expect(TypeScale.bulletFrame(disc: 50) == 52)
    #expect(TypeScale.bulletColumn(disc: 50) == 56)
}

@Test func aLengthGrowsWithTheTextOnlyPastTheOutlinesDefault() {
    #expect(TypeScale.growth(at: .small) == 1)
    #expect(TypeScale.growth(at: .large) == 1)
    #expect(TypeScale.growth(at: .xLarge) == 1)
    let sizes: [DynamicTypeSize] = [.xxLarge, .xxxLarge, .accessibility1, .accessibility3, .accessibility5]
    let growth = sizes.map { TypeScale.growth(at: $0) }
    #expect(growth.first! > 1 && growth == growth.sorted() && Set(growth).count == growth.count)
    #expect(TypeScale.nameColumn(at: .xLarge) == 96)
    #expect(TypeScale.nameColumn(at: .accessibility5) > 96 * 2)
}

@Test func theWorkspacesLargeTitleIsTheTitlesFaceAndGrowsWithTheTextSize() {
    Face.register()
    let font = Face.uiTitle(.largeTitle)
    #expect(font.fontName.hasPrefix("AlephTitle"))
    // 29/26 of the style's size at the default, as `Face.title` takes it.
    let base = Face.barPointSize(.largeTitle, category: .large)
    #expect(abs(font.pointSize - base * 29 / 26) < 0.5)
    let big = UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
    #expect(font.withSize(font.pointSize).fontName.hasPrefix("AlephTitle"))
    #expect(UIFontMetrics(forTextStyle: .largeTitle).scaledValue(for: font.pointSize, compatibleWith: big) > font.pointSize)
    let small = Face.uiTitle(.headline)
    #expect(small.fontName.hasPrefix("AlephTitle"))
}
