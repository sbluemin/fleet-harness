import SwiftUI

/// Local draft for editing Admiral appearance (`GET/POST /api/v1/admiral/style`).
/// Changes stay local until Save; Cancel discards unsaved edits.
struct AdmiralLookDraft: Equatable, Sendable {
  let storedStyle: AdmiralStyle
  var tone: AdmiralIdentityTone
  var hat: AdmiralHat
  var cape: AdmiralCape
  var trail: AdmiralTrail

  init(style: AdmiralStyle) {
    self.storedStyle = style
    self.tone = style.tone
    self.hat = style.hatKind
    self.cape = style.capeKind
    self.trail = style.trailKind
  }

  var currentStyle: AdmiralStyle {
    AdmiralStyle(tone: tone, hat: hat, cape: cape, trail: trail)
  }

  var isDirty: Bool { currentStyle != storedStyle }
  var isDefault: Bool { currentStyle == .default }

  mutating func resetToDefault() {
    tone = .amber
    hat = .admiral
    cape = .starlight
    trail = .stardust
  }
}

/// Native sheet for customizing the 3D Starlight Fairy Admiral's tone, headwear, cape, and trail.
/// C-A06: Re-fetches latest style on appear and enables Save only when dirty.
struct AdmiralLookSheetView: View {
  @ObservedObject var store: AdmiralStore
  let onDismiss: () -> Void

  @State private var draft: AdmiralLookDraft
  @State private var previewState: AdmiralStarState = .idle
  @State private var errorText: String?

  @Environment(\.colorScheme) private var colorScheme

  private var strings: AdmiralStrings { AdmiralStrings() }
  private var isSaving: Bool { store.savingStyle }

  init(store: AdmiralStore, onDismiss: @escaping () -> Void) {
    self.store = store
    self.onDismiss = onDismiss
    _draft = State(initialValue: AdmiralLookDraft(style: store.style))
  }

  var body: some View {
    let accent = draft.tone.color(for: colorScheme)

    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 22) {
          heroSection(accent: accent)

          if let errorText {
            Label(errorText, systemImage: "exclamationmark.triangle.fill")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
              .accessibilityIdentifier("admiralLookError")
          }

          toneSection(accent: accent)
          hatSection(accent: accent)
          capeSection(accent: accent)
          trailSection(accent: accent)
          resetSection
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 16)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
      }
      .background(Color(.systemGroupedBackground).ignoresSafeArea())
      .navigationTitle(strings.lookTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancel, action: onDismiss)
            .foregroundStyle(FleetPalette.text)
            .disabled(isSaving)
            .accessibilityIdentifier("admiralLookCancel")
        }
        ToolbarItem(placement: .confirmationAction) {
          if isSaving {
            ProgressView()
              .tint(accent)
          } else {
            Button(strings.lookSave) {
              Task { await save() }
            }
            .fontWeight(.semibold)
            .foregroundStyle(draft.isDirty ? accent : FleetPalette.tertiary)
            .disabled(!draft.isDirty)
            .accessibilityIdentifier("admiralLookSave")
          }
        }
      }
      .task {
        // C-A06: Re-fetch latest style when opening Look sheet; sync draft if untouched
        let latest = await store.refreshStyle()
        if !draft.isDirty {
          draft = AdmiralLookDraft(style: latest)
        }
      }
    }
    .tint(accent)
    .interactiveDismissDisabled(isSaving)
    .accessibilityIdentifier("admiralLookSheet")
  }

  // MARK: - Sections

  private func heroSection(accent: Color) -> some View {
    VStack(spacing: 12) {
      ZStack {
        Circle()
          .fill(
            RadialGradient(
              colors: [
                accent.opacity(colorScheme == .dark ? 0.24 : 0.16),
                accent.opacity(0.0),
              ],
              center: .center,
              startRadius: 12,
              endRadius: 68
            )
          )
          .frame(width: 136, height: 136)

        AdmiralStarAvatarView(
          style: draft.currentStyle,
          starState: previewState,
          attentionIsError: false,
          size: 112
        )
      }

      Picker(strings.lookPreviewLabel, selection: $previewState) {
        ForEach([AdmiralStarState.idle, .working, .complete, .attention], id: \.self) { state in
          Text(strings.lookPreviewStateName(state)).tag(state)
        }
      }
      .pickerStyle(.segmented)
      .tint(accent)
      .accessibilityLabel(strings.lookPreviewLabel)
      .accessibilityIdentifier("admiralLookPreview")

      Text("\(strings.hatName(draft.hat)) · \(strings.capeName(draft.cape)) · \(strings.toneName(draft.tone))")
        .fleetFont(.footnote, weight: .medium)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
  }

  private func toneSection(accent: Color) -> some View {
    let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 8)
    return VStack(alignment: .leading, spacing: 10) {
      sectionTitle(strings.lookToneSection)
      LazyVGrid(columns: columns, spacing: 8) {
        ForEach(AdmiralIdentityTone.allCases, id: \.self) { tone in
          let selected = draft.tone == tone
          let rgb = Admiral3DSpecMath.resolveStarRgb(tone: tone)
          let swatch = Color(red: Double(rgb.x), green: Double(rgb.y), blue: Double(rgb.z))
          Button {
            draft.tone = tone
            MobileHomeHaptics.selection()
          } label: {
            ZStack {
              Circle()
                .fill(swatch)
                .frame(width: 32, height: 32)
                .overlay(
                  Circle()
                    .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
                )
              if selected {
                Image(systemName: "checkmark")
                  .font(.system(size: 13, weight: .bold))
                  .foregroundStyle(tone == .amber ? Color.black.opacity(0.75) : Color.white)
                  .shadow(color: .black.opacity(0.25), radius: 1, x: 0, y: 1)
              }
            }
            .frame(width: 38, height: 38)
            .overlay(
              Circle()
                .strokeBorder(selected ? accent : .clear, lineWidth: 2.2)
            )
            .contentShape(Circle())
          }
          .buttonStyle(.plain)
          .disabled(isSaving)
          .accessibilityLabel(strings.toneName(tone))
          .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("admiralLookTone.\(tone.rawValue)")
        }
      }
    }
  }

  private func hatSection(accent: Color) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      sectionTitle(strings.lookHatSection)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 94, maximum: 132), spacing: 10)], spacing: 10) {
        ForEach(AdmiralHat.allCases, id: \.self) { hat in
          let selected = draft.hat == hat
          let tileStyle = AdmiralStyle(tone: draft.tone, hat: hat, cape: draft.cape, trail: draft.trail)
          Button {
            draft.hat = hat
            MobileHomeHaptics.selection()
          } label: {
            VStack(spacing: 6) {
              AdmiralStarAvatarView(
                style: tileStyle,
                starState: .idle,
                size: 48,
                staticPreview: true
              )
              Text(strings.hatName(hat))
                .fleetFont(.caption1, weight: selected ? .bold : .medium)
                .foregroundStyle(selected ? FleetPalette.text : FleetPalette.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .padding(.horizontal, 6)
            .background(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(selected ? accent.opacity(0.16) : Color(.secondarySystemGroupedBackground))
            )
            .overlay(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(selected ? accent : .clear, lineWidth: 2)
            )
          }
          .buttonStyle(.plain)
          .disabled(isSaving)
          .accessibilityLabel(strings.hatName(hat))
          .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("admiralLookHat.\(hat.rawValue)")
        }
      }
    }
  }

  private func capeSection(accent: Color) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      sectionTitle(strings.lookCapeSection)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 100, maximum: 150), spacing: 10)], spacing: 10) {
        ForEach(AdmiralCape.allCases, id: \.self) { cape in
          let selected = draft.cape == cape
          Button {
            draft.cape = cape
            MobileHomeHaptics.selection()
          } label: {
            HStack(spacing: 8) {
              capeSwatch(cape)
              Text(strings.capeName(cape))
                .fleetFont(.caption1, weight: selected ? .bold : .medium)
                .foregroundStyle(selected ? FleetPalette.text : FleetPalette.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(selected ? accent.opacity(0.16) : Color(.secondarySystemGroupedBackground))
            )
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(selected ? accent : .clear, lineWidth: 1.8)
            )
          }
          .buttonStyle(.plain)
          .disabled(isSaving)
          .accessibilityLabel(strings.capeName(cape))
          .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("admiralLookCape.\(cape.rawValue)")
        }
      }
    }
  }

  private func trailSection(accent: Color) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      sectionTitle(strings.lookTrailSection)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 96, maximum: 140), spacing: 10)], spacing: 10) {
        ForEach(AdmiralTrail.allCases, id: \.self) { trail in
          let selected = draft.trail == trail
          Button {
            draft.trail = trail
            MobileHomeHaptics.selection()
          } label: {
            HStack(spacing: 6) {
              Image(systemName: trailSymbol(trail))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(selected ? accent : FleetPalette.secondary)
              Text(strings.trailName(trail))
                .fleetFont(.caption1, weight: selected ? .bold : .medium)
                .foregroundStyle(selected ? FleetPalette.text : FleetPalette.secondary)
                .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 10)
            .padding(.vertical, 10)
            .background(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(selected ? accent.opacity(0.16) : Color(.secondarySystemGroupedBackground))
            )
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(selected ? accent : .clear, lineWidth: 1.8)
            )
          }
          .buttonStyle(.plain)
          .disabled(isSaving)
          .accessibilityLabel(strings.trailName(trail))
          .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("admiralLookTrail.\(trail.rawValue)")
        }
      }
      Text(strings.lookTrailNote)
        .fleetFont(.caption2)
        .foregroundStyle(FleetPalette.tertiary)
    }
  }

  private var resetSection: some View {
    HStack {
      Button(strings.lookReset) {
        draft.resetToDefault()
        MobileHomeHaptics.selection()
      }
      .fleetFont(.subheadline, weight: .medium)
      .foregroundStyle(FleetPalette.secondary)
      .disabled(isSaving || draft.isDefault)
      .accessibilityIdentifier("admiralLookReset")
      Spacer()
    }
    .padding(.top, 4)
  }

  // MARK: - Helpers

  private func sectionTitle(_ title: String) -> some View {
    Text(title)
      .fleetFont(.footnote, weight: .bold)
      .foregroundStyle(.secondary)
  }

  @ViewBuilder
  private func capeSwatch(_ cape: AdmiralCape) -> some View {
    switch cape {
    case .starlight:
      Circle()
        .fill(LinearGradient(colors: [Color(red: 0.14, green: 0.19, blue: 0.44), Color(red: 0.96, green: 0.78, blue: 0.26)], startPoint: .topLeading, endPoint: .bottomTrailing))
        .frame(width: 18, height: 18)
    case .hero:
      Circle()
        .fill(LinearGradient(colors: [Color(red: 0.72, green: 0.13, blue: 0.18), Color(red: 0.96, green: 0.56, blue: 0.34)], startPoint: .topLeading, endPoint: .bottomTrailing))
        .frame(width: 18, height: 18)
    case .forest:
      Circle()
        .fill(LinearGradient(colors: [Color(red: 0.12, green: 0.42, blue: 0.25), Color(red: 0.45, green: 0.84, blue: 0.54)], startPoint: .topLeading, endPoint: .bottomTrailing))
        .frame(width: 18, height: 18)
    case .aurora:
      Circle()
        .fill(LinearGradient(colors: [Color(red: 0.08, green: 0.90, blue: 0.96), Color(red: 0.50, green: 0.26, blue: 0.94), Color(red: 1.0, green: 0.88, blue: 0.34)], startPoint: .topLeading, endPoint: .bottomTrailing))
        .frame(width: 18, height: 18)
    case .none:
      Image(systemName: "nosign")
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(FleetPalette.tertiary)
        .frame(width: 18, height: 18)
    }
  }

  private func trailSymbol(_ trail: AdmiralTrail) -> String {
    switch trail {
    case .stardust: return "sparkles"
    case .sakura: return "camera.macro"
    case .rainbow: return "rainbow"
    case .none: return "nosign"
    }
  }

  private func save() async {
    errorText = nil
    guard draft.isDirty else {
      onDismiss()
      return
    }
    let ok = await store.saveStyle(draft.currentStyle)
    if ok {
      MobileHomeHaptics.selection()
      onDismiss()
    } else {
      errorText = strings.lookSaveFailed
    }
  }
}
