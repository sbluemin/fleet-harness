import SwiftUI

extension EnvironmentValues {
  /// Receives the whole avatar book a look save returned, so every avatar of this login repaints at once.
  @Entry var commodoreAvatarBookSaved: (([String: MongleLook]) -> Void)? = nil
}

/// The name and look being edited (6272638ac `CommodoreAliasSheet`). Nothing is written until Save;
/// Cancel drops the draft and leaves the stored values as they were.
struct CommodoreLookDraft: Equatable {
  /// `COMMODORE_ALIAS_MAX_LENGTH`, counted in code points like the server.
  static let maxAliasLength = 40

  private(set) var storedAlias: String?
  private(set) var storedLook: MongleLook
  var name: String
  private(set) var base: Int
  private(set) var tone: String?

  init(alias: String?, look: MongleLook) {
    let trimmed = alias?.trimmingCharacters(in: .whitespacesAndNewlines)
    storedAlias = (trimmed?.isEmpty ?? true) ? nil : trimmed
    storedLook = look
    name = storedAlias ?? ""
    base = look.base
    tone = look.tone
  }

  static func clamp(_ value: String) -> String {
    let scalars = value.unicodeScalars
    guard scalars.count > maxAliasLength else { return value }
    var view = String.UnicodeScalarView()
    view.append(contentsOf: scalars.prefix(maxAliasLength))
    return String(view)
  }

  /// An empty name clears the alias, like the web sheet.
  var savedAlias: String? {
    let next = Self.clamp(name).trimmingCharacters(in: .whitespacesAndNewlines)
    return next.isEmpty ? nil : next
  }

  var nameChanged: Bool { savedAlias != storedAlias }
  var lookChanged: Bool { base != storedLook.base || tone != storedLook.tone }
  var isDirty: Bool { nameChanged || lookChanged }

  /// A promoted Commodore keeps its signature color, so picking one drops the tone.
  mutating func selectBase(_ id: Int, promoted: Bool) {
    base = id
    if promoted { tone = nil }
  }

  mutating func selectTone(_ next: String?, promoted: Bool) {
    guard !promoted else { return }
    tone = next
  }

  mutating func reset(origin: Int) {
    base = origin
    tone = nil
  }

  mutating func markNameSaved() { storedAlias = savedAlias }
  mutating func markLookSaved() { storedLook = MongleLook(base: base, tone: tone, origin: storedLook.origin) }
}

struct CommodoreLookSaveResult: Equatable {
  enum Failure: Equatable { case name, look(String) }

  var nameSaved = false
  var lookSaved = false
  var failure: Failure?

  static let unchanged = CommodoreLookSaveResult()
}

/// Saves the name first, then the look (the web order). A failed name write stops before the look, so
/// nothing changes; a failed look after a saved name is reported as a partial save.
@MainActor
enum CommodoreLookSaver {
  static func save(
    _ draft: CommodoreLookDraft,
    saveAlias: (String?) async -> Bool,
    saveLook: (Int, String?) async throws -> [String: MongleLook],
    onBook: ([String: MongleLook]) -> Void,
    describe: (Error) -> String
  ) async -> CommodoreLookSaveResult {
    var result = CommodoreLookSaveResult()
    if draft.nameChanged {
      guard await saveAlias(draft.savedAlias) else {
        result.failure = .name
        return result
      }
      result.nameSaved = true
    }
    if draft.lookChanged {
      do {
        let book = try await saveLook(draft.base, draft.tone)
        onBook(book)
        result.lookSaved = true
      } catch is CancellationError {
        result.failure = .look("")
      } catch {
        result.failure = .look(describe(error))
      }
    }
    return result
  }
}

// MARK: - Sheet

struct CommodoreLookSheet: View {
  let commodoreId: String
  let label: String
  let isKorean: Bool
  let saveAlias: (String?) async -> Bool
  let aliasError: () -> String?
  let saveLook: (Int, String?) async throws -> [String: MongleLook]
  let describe: (Error) -> String
  /// `previous` is the look to put back, when the look changed.
  let onSaved: (_ notice: String, _ previous: MongleLook?) -> Void
  let onCancel: () -> Void

  @State private var draft: CommodoreLookDraft
  @State private var isSaving = false
  @State private var errorText: String?
  @Environment(\.commodoreAvatarBookSaved) private var bookSaved

  private let spec = MongleSpec.shared

  init(
    commodoreId: String,
    label: String,
    alias: String?,
    look: MongleLook,
    isKorean: Bool,
    saveAlias: @escaping (String?) async -> Bool,
    aliasError: @escaping () -> String?,
    saveLook: @escaping (Int, String?) async throws -> [String: MongleLook],
    describe: @escaping (Error) -> String,
    onSaved: @escaping (_ notice: String, _ previous: MongleLook?) -> Void,
    onCancel: @escaping () -> Void
  ) {
    self.commodoreId = commodoreId
    self.label = label
    self.isKorean = isKorean
    self.saveAlias = saveAlias
    self.aliasError = aliasError
    self.saveLook = saveLook
    self.describe = describe
    self.onSaved = onSaved
    self.onCancel = onCancel
    _draft = State(initialValue: CommodoreLookDraft(alias: alias, look: look))
  }

  private var strings: CommodoreLookStrings { CommodoreLookStrings(isKorean: isKorean) }
  private var isPromoted: Bool { spec?.isPromotedBase(draft.base) ?? false }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 22) {
          CommodoreLookHero(base: draft.base, tone: draft.tone, isKorean: isKorean)
          nameField
          if let errorText {
            Label(errorText, systemImage: "exclamationmark.triangle.fill")
              .fleetFont(.footnote)
              .foregroundStyle(.red)
              .accessibilityIdentifier("commodoreLookError")
          }
          if let spec {
            CommodoreLookPicker(
              base: draft.base, tone: draft.tone, isKorean: isKorean, isDisabled: isSaving,
              onBase: { draft.selectBase($0, promoted: spec.isPromotedBase($0)) },
              onTone: { draft.selectTone($0, promoted: isPromoted) }
            )
            actions(spec)
          }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 16)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
      }
      .background(Color(.systemGroupedBackground).ignoresSafeArea())
      .navigationTitle(strings.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancel, action: onCancel)
            .disabled(isSaving)
            .accessibilityIdentifier("commodoreLookCancel")
        }
        ToolbarItem(placement: .confirmationAction) {
          if isSaving {
            ProgressView()
          } else {
            Button(strings.save) { Task { await save() } }
              .fontWeight(.semibold)
              .accessibilityIdentifier("commodoreLookSave")
          }
        }
      }
    }
    .interactiveDismissDisabled(isSaving)
    .accessibilityIdentifier("commodoreLookSheet")
  }

  // MARK: Parts

  private var nameField: some View {
    TextField(label, text: $draft.name)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.done)
      .onSubmit { Task { await save() } }
      .onChange(of: draft.name) { _, next in
        let clamped = CommodoreLookDraft.clamp(next)
        if clamped != next { draft.name = clamped }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .disabled(isSaving)
      .accessibilityLabel(strings.nameAria(label))
      .accessibilityIdentifier("commodoreLookName")
  }

  private func actions(_ spec: MongleSpec) -> some View {
    HStack(spacing: 10) {
      Button {
        let plain = spec.presets.map(\.id).filter { !spec.isPromotedBase($0) && $0 != draft.base }
        if let next = plain.randomElement() { draft.selectBase(next, promoted: false) }
      } label: {
        Label(strings.reroll, systemImage: "dice")
      }
      .accessibilityIdentifier("commodoreLookReroll")
      Button {
        let origin = draft.storedLook.origin ?? spec.fallbackBase(forKey: MongleSpec.commodoreAvatarKey(commodoreId))
        draft.reset(origin: origin)
      } label: {
        Label(strings.reset, systemImage: "arrow.uturn.backward")
      }
      .accessibilityIdentifier("commodoreLookReset")
    }
    .buttonStyle(.bordered)
    .disabled(isSaving)
  }

  // MARK: Save

  private func save() async {
    guard !isSaving else { return }
    guard draft.isDirty else {
      onCancel()
      return
    }
    isSaving = true
    errorText = nil
    let before = draft
    let result = await CommodoreLookSaver.save(
      before,
      saveAlias: saveAlias,
      saveLook: saveLook,
      onBook: { book in bookSaved?(book) },
      describe: describe
    )
    isSaving = false
    if result.nameSaved { draft.markNameSaved() }
    if result.lookSaved { draft.markLookSaved() }
    switch result.failure {
    case nil:
      let voiceChanged = result.lookSaved
        && spec?.voice(ofBase: before.storedLook.base) != spec?.voice(ofBase: before.base)
      onSaved(strings.savedNotice(
        voiceChanged: voiceChanged, lookChanged: before.lookChanged,
        aliasCleared: before.nameChanged && before.savedAlias == nil
      ), result.lookSaved ? before.storedLook : nil)
    case .name:
      errorText = aliasError() ?? strings.nameFailed
    case .look(let detail):
      let head = result.nameSaved ? strings.partialFailed : strings.lookFailed
      errorText = detail.isEmpty ? head : "\(head) \(detail)"
    }
  }
}

// MARK: - Shared look parts (editor and create sheet)

struct CommodoreLookHero: View {
  let base: Int
  let tone: String?
  let isKorean: Bool
  var size: CGFloat = 88

  @State private var preview = "idle"
  private let spec = MongleSpec.shared
  private var strings: CommodoreLookStrings { CommodoreLookStrings(isKorean: isKorean) }

  var body: some View {
    VStack(spacing: 10) {
      if let spec {
        MongleAvatarView(input: MongleAvatarInput(
          baseId: base, tone: tone, role: "commodore", state: preview,
          activity: nil, size: size
        ))
        .id("\(base)-\(tone ?? "")")
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 6) {
            ForEach(CommodoreLookStrings.previewStates, id: \.self) { state in
              Button { preview = state } label: {
                Text(strings.state(state))
                  .fleetFont(.subheadline, weight: .medium)
                  .fixedSize()
                  .padding(.horizontal, 12)
                  .padding(.vertical, 8)
                  .background(preview == state ? Color.accentColor.opacity(0.16) : FleetPalette.capsule, in: Capsule())
                  .frame(minHeight: 44)
              }
              .buttonStyle(.plain)
              .accessibilityAddTraits(preview == state ? .isSelected : [])
            }
          }
        }
        .scrollBounceBehavior(.basedOnSize)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(strings.preview)
        .accessibilityIdentifier("commodoreLookPreview")
        Text(strings.baseName(base, spec: spec))
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
      }
    }
    .frame(maxWidth: .infinity)
  }
}

struct CommodoreLookPicker: View {
  let base: Int
  let tone: String?
  let isKorean: Bool
  let isDisabled: Bool
  let onBase: (Int) -> Void
  let onTone: (String) -> Void

  private var strings: CommodoreLookStrings { CommodoreLookStrings(isKorean: isKorean) }
  private var isPromoted: Bool { MongleSpec.shared?.isPromotedBase(base) ?? false }

  var body: some View {
    if let spec = MongleSpec.shared {
      VStack(alignment: .leading, spacing: 22) {
        shapeSection(spec)
        toneSection(spec)
      }
    }
  }

  private func shapeSection(_ spec: MongleSpec) -> some View {
    let plain = spec.presets.filter { !spec.isPromotedBase($0.id) }
    let promoted = spec.presets.filter { spec.isPromotedBase($0.id) }
    return VStack(alignment: .leading, spacing: 10) {
      if !promoted.isEmpty {
        sectionTitle(strings.promotedGroup)
        baseGrid(promoted, spec: spec, group: strings.promotedGroup)
      }
      sectionTitle(strings.baseGroup)
        .padding(.top, promoted.isEmpty ? 0 : 4)
      baseGrid(plain, spec: spec, group: strings.baseGroup)
    }
  }

  private func baseGrid(_ presets: [MonglePreset], spec: MongleSpec, group: String) -> some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 56, maximum: 72), spacing: 10)], spacing: 10) {
      ForEach(presets, id: \.id) { preset in
        let selected = base == preset.id
        let promoted = spec.isPromotedBase(preset.id)
        Button {
          onBase(preset.id)
        } label: {
          // Hold grid faces still in their vivid idle look so the open sheet does not keep redrawing every cell.
          MongleAvatarView(input: MongleAvatarInput(
            baseId: preset.id, tone: promoted ? nil : tone, role: "commodore", state: "idle",
            activity: nil, size: 44, isStatic: true
          ))
          .frame(width: 56, height: 56)
          .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .fill(selected ? Color.accentColor.opacity(0.16) : Color(.secondarySystemGroupedBackground))
          )
          .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .strokeBorder(selected ? Color.accentColor : .clear, lineWidth: 2)
          )
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .accessibilityLabel(strings.baseName(preset.id, spec: spec))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("commodoreLookBase.\(preset.id)")
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(group)
  }

  private func toneSection(_ spec: MongleSpec) -> some View {
    let effective = tone ?? spec.preset(forBase: base).tone
    return VStack(alignment: .leading, spacing: 10) {
      sectionTitle(strings.toneGroup)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 38, maximum: 44), spacing: 6)], alignment: .leading, spacing: 8) {
        ForEach(CommodoreLookStrings.tones, id: \.self) { swatch in
          let rgb = spec.vivid[swatch] ?? [0.5, 0.5, 0.5]
          let selected = !isPromoted && effective == swatch
          Button {
            onTone(swatch)
          } label: {
            Circle()
              .fill(Color(red: Double(rgb[0]), green: Double(rgb[1]), blue: Double(rgb[2])))
              .frame(width: 30, height: 30)
              .overlay(Circle().strokeBorder(Color.primary.opacity(selected ? 0.9 : 0), lineWidth: 2.5).padding(-4))
              .frame(width: 38, height: 38)
              .contentShape(Circle())
          }
          .buttonStyle(.plain)
          .disabled(isDisabled || isPromoted)
          .accessibilityLabel(strings.tone(swatch))
          .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("commodoreLookTone.\(swatch)")
        }
      }
      .opacity(isPromoted ? 0.4 : 1)
      if isPromoted {
        Text(strings.toneLocked)
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
      }
    }
  }

  private func sectionTitle(_ text: String) -> some View {
    Text(text)
      .fleetFont(.subheadline, weight: .semibold)
      .foregroundStyle(.secondary)
      .accessibilityAddTraits(.isHeader)
  }
}

// MARK: - Editing host

/// Opens the editor for a loaded Commodore, applies the saved book and offers to take a new look back for 8 seconds.
struct CommodoreLookEditing: ViewModifier {
  @ObservedObject var store: CommodoreProfileStore
  @Binding var isPresented: Bool

  private struct Applied: Equatable {
    let id = UUID()
    let message: String
    let previous: MongleLook?
    var failed = false
  }

  @State private var applied: Applied?
  @State private var isUndoing = false
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  @Environment(\.commodoreAvatarBookSaved) private var bookSaved

  func body(content: Content) -> some View {
    let ko = store.strings.isKorean
    content
      .sheet(isPresented: $isPresented) {
        if let avatarBook, let spec = MongleSpec.shared, let view = store.view {
          CommodoreLookSheet(
            commodoreId: store.commodoreId,
            label: store.summary.map(\.label) ?? store.displayName,
            alias: view.state.alias,
            look: spec.resolveLook(forCommodoreId: store.commodoreId, in: avatarBook),
            isKorean: ko,
            saveAlias: { await store.saveAlias($0) },
            aliasError: { store.errorMessage },
            saveLook: { try await store.setAvatar(MongleLook(base: $0, tone: $1)) },
            describe: { store.strings.errorMessage($0) },
            onSaved: { message, previous in
              store.statusNotice = nil
              applied = Applied(message: message, previous: previous)
              isPresented = false
            },
            onCancel: { isPresented = false }
          )
          .environment(\.locale, Locale(identifier: ko ? "ko" : "en"))
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if let applied { banner(applied, strings: CommodoreLookStrings(isKorean: ko)) }
      }
      .animation(.easeOut(duration: 0.18), value: applied)
      .task(id: applied?.id) {
        guard let shown = applied else { return }
        try? await Task.sleep(for: .seconds(8))
        if !Task.isCancelled, applied?.id == shown.id, !isUndoing { applied = nil }
      }
  }

  private func banner(_ applied: Applied, strings: CommodoreLookStrings) -> some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        Text(applied.failed ? strings.lookFailed : applied.previous == nil ? applied.message : strings.applied)
          .fleetFont(.subheadline, weight: .semibold)
        if !applied.failed, applied.previous != nil, applied.message == strings.voiceNextTurn {
          Text(applied.message).fleetFont(.footnote).foregroundStyle(FleetPalette.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let previous = applied.previous {
        Button(strings.undo) { undo(to: previous) }
          .fleetFont(.subheadline, weight: .semibold)
          .frame(minHeight: 44)
          .disabled(isUndoing || !store.canEdit)
          .accessibilityIdentifier("commodoreLookUndo")
      }
    }
    .foregroundStyle(FleetPalette.text)
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
    .frame(minHeight: 52)
    .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1))
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .frame(maxWidth: 560)
    .transition(.move(edge: .bottom).combined(with: .opacity))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commodoreLookApplied")
  }

  private func undo(to previous: MongleLook) {
    guard !isUndoing else { return }
    isUndoing = true
    Task {
      do {
        bookSaved?(try await store.setAvatar(previous))
        applied = nil
      } catch {
        // Shown again with the same way back, so the tap can be repeated.
        applied = Applied(message: "", previous: previous, failed: true)
      }
      isUndoing = false
    }
  }
}

// MARK: - Strings (6272638ac i18n)

struct CommodoreLookStrings {
  let isKorean: Bool

  static let tones = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"]
  static let previewStates = ["idle", "running", "awaiting", "unseen", "ended"]

  var title: String { isKorean ? "이름·모양 바꾸기" : "Name and look" }
  var shape: String { isKorean ? "모양과 색" : "Shape and color" }
  var cancel: String { isKorean ? "취소" : "Cancel" }
  var save: String { isKorean ? "저장" : "Save" }
  var reroll: String { isKorean ? "다시 뽑기" : "Draw again" }
  var reset: String { isKorean ? "처음 값으로" : "Back to first" }
  var preview: String { isKorean ? "미리보기" : "Preview" }
  var baseGroup: String { isKorean ? "캐릭터" : "Character" }
  var toneGroup: String { isKorean ? "색" : "Color" }
  var promotedGroup: String { isKorean ? "진급 사령관" : "Promoted commodores" }
  var applied: String { isKorean ? "적용했어요" : "Applied" }
  var undo: String { isKorean ? "되돌리기" : "Undo" }
  var toneLocked: String { isKorean ? "시그니처 색으로 고정" : "Locked to the signature color" }
  var voiceNextTurn: String { isKorean ? "다음 턴부터 새 세션으로 답해요" : "Replies start a fresh session from the next turn" }
  var aliasSaved: String { isKorean ? "별칭을 저장했어요" : "Alias saved" }
  var aliasCleared: String { isKorean ? "별칭을 지웠어요" : "Alias cleared" }
  var changesSaved: String { isKorean ? "변경 사항을 저장했어요" : "Changes saved" }

  /// The alias notices only when the name alone changed; a look change says what it saved in general.
  func savedNotice(voiceChanged: Bool, lookChanged: Bool, aliasCleared cleared: Bool) -> String {
    if voiceChanged { return voiceNextTurn }
    if lookChanged { return changesSaved }
    return cleared ? aliasCleared : aliasSaved
  }
  var nameFailed: String { isKorean ? "이름을 저장하지 못했어요. 바뀐 것은 없어요." : "Couldn't save the name. Nothing changed." }
  var lookFailed: String { isKorean ? "모양을 저장하지 못했어요." : "Couldn't save the look." }
  var partialFailed: String {
    isKorean ? "이름은 저장했지만 모양은 저장하지 못했어요. 다시 저장해 보세요." : "The name was saved, but the look wasn't. Try saving again."
  }

  func nameAria(_ label: String) -> String { isKorean ? "\(label) 사령관 별칭" : "Commodore alias for \(label)" }

  func state(_ name: String) -> String {
    switch name {
    case "running": isKorean ? "진행 중" : "Working"
    case "awaiting": isKorean ? "답을 기다림" : "Waiting"
    case "unseen": isKorean ? "새 답" : "New reply"
    case "ended": isKorean ? "끝남" : "Ended"
    default: isKorean ? "대기 중" : "Idle"
    }
  }

  func tone(_ key: String) -> String {
    let names: [String: (String, String)] = [
      "crimson": ("다홍", "Crimson"), "amber": ("호박", "Amber"), "moss": ("이끼", "Moss"), "teal": ("청록", "Teal"),
      "cerulean": ("하늘", "Sky"), "indigo": ("남색", "Indigo"), "plum": ("자두", "Plum"), "rose": ("장미", "Rose"),
    ]
    guard let pair = names[key] else { return key }
    return isKorean ? pair.0 : pair.1
  }

  /// `MONGLE_BASES` and `PROMOTED_BASES` names in `fleet-protocol/features/workspace/shared/avatars.ts`.
  func baseName(_ id: Int, spec: MongleSpec) -> String {
    let names: [(String, String)] = [
      ("몽이", "Puff"), ("구름이", "Cloud"), ("떡이", "Mochi"), ("콩이", "Bean"), ("방울이", "Drop"),
      ("꽃이", "Blossom"), ("돌이", "Pebble"), ("사탕이", "Candy"), ("알이", "Egg"), ("만두", "Dumpling"),
      ("솜이", "Fluff"), ("젤리", "Jelly"), ("찰떡", "Chewy"), ("콩콩", "Beanie"), ("꽃잎", "Petal"),
      ("토리", "Tori"), ("보리", "Bori"), ("도리", "Dori"),
    ]
    guard id >= 1, id <= names.count else { return "\(id)" }
    return isKorean ? names[id - 1].0 : names[id - 1].1
  }
}
