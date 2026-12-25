import SwiftUI

// MARK: - Ports

/// The shared order and sections with their one write path. The default cannot write, which is what a
/// read-only connection gets.
struct CommodoreSidebarPort {
  var state = CommodoreSidebarState()
  var canEdit = false
  var isBusy = false
  var failure: CommodoreSidebarFailure? = nil
  var run: @MainActor (CommodoreSidebarCommand) -> Task<CommodoreSidebarResult?, Never>? = { _ in nil }
  var clearFailure: @MainActor () -> Void = {}

  /// Commodores and TaskForces in one list, in the order the Console sidebar shows them.
  func faces(_ commodores: [CommodoreSummary], _ taskForces: [TaskForceSummary]) -> [TaskForceHomeFace] {
    TaskForceHomeOrdering.mixedList(
      commodores: commodores, taskForces: taskForces,
      order: state.order.isEmpty ? commodores.map(\.commodoreId) : state.order
    )
  }
}

/// What a Commodore row's long-press menu can do. Nil on a read-only connection, where no menu opens.
struct CommodoreRowActions {
  let settings: (String) -> Void
  let createTaskForce: (String) -> Void
  let addTheater: (String) -> Void
  let delete: (String) -> Void
  let reorder: () -> Void
}

struct CommodoreSectionActions {
  let create: (_ rowId: String?, _ afterId: String?) -> Void
  let rename: (CommodoreSidebarSection) -> Void
  let delete: (CommodoreSidebarSection) -> Void
}

extension EnvironmentValues {
  @Entry var commodoreSidebar = CommodoreSidebarPort()
  @Entry var commodoreRowActions: CommodoreRowActions? = nil
  @Entry var commodoreSectionActions: CommodoreSectionActions? = nil
}

// MARK: - Strings (Console `sidebar.*`)

struct CommodoreSidebarStrings {
  var isKorean = FleetAppLanguage.isKorean

  var none: String { isKorean ? "섹션 없음" : "No section" }
  var defaultName: String { isKorean ? "새 섹션" : "New section" }
  var create: String { isKorean ? "새 섹션 만들기" : "Create new section" }
  var move: String { isKorean ? "섹션으로 이동" : "Move to section" }
  var rename: String { isKorean ? "이름 바꾸기" : "Rename" }
  var up: String { isKorean ? "위로 이동" : "Move up" }
  var down: String { isKorean ? "아래로 이동" : "Move down" }
  var createBelow: String { isKorean ? "아래에 새 섹션" : "New section below" }
  var delete: String { isKorean ? "섹션 삭제" : "Delete section" }
  var empty: String { isKorean ? "사령관이 없어요" : "No commodores" }
  var dropHere: String { isKorean ? "사령관을 여기로 끌어 오세요" : "Drag commodores here" }
  var cancel: String { isKorean ? "취소" : "Cancel" }
  var save: String { isKorean ? "저장" : "Save" }
  var done: String { isKorean ? "완료" : "Done" }
  var dismiss: String { isKorean ? "닫기" : "Dismiss" }
  var reorder: String { isKorean ? "순서 바꾸기" : "Reorder" }
  var settings: String { isKorean ? "사령관 설정" : "Commodore settings" }
  var createTaskForce: String { isKorean ? "태스크포스 만들기" : "Create TaskForce" }
  var addTheater: String { isKorean ? "작전 구역 추가" : "Add Theater" }
  var deleteCommodore: String { isKorean ? "사령관 삭제" : "Delete commodore" }

  func actions(_ name: String) -> String { isKorean ? "\(name) 섹션 동작" : "\(name) section actions" }

  func deleteQuestion(_ name: String) -> String {
    isKorean
      ? "'\(name)' 섹션을 삭제하고 안의 사령관을 '섹션 없음'으로 옮길까요?"
      : "Delete the “\(name)” section, moving its commodores to “No section”?"
  }

  func failure(_ failure: CommodoreSidebarFailure) -> String {
    switch failure {
    case .order: isKorean ? "섹션 순서를 저장하지 못했어요." : "Could not save the section order."
    case .section:
      isKorean ? "섹션 변경을 저장하지 못했어요. 다시 시도해 주세요." : "Could not save the section change. Try again."
    }
  }
}

// MARK: - List parts

/// Rows of a Commodore list under their section headers, or flat while there is no section.
struct CommodoreSidebarRows<Row: View>: View {
  let faces: [TaskForceHomeFace]
  var inset: CGFloat = 20
  @ViewBuilder let row: (TaskForceHomeFace) -> Row

  @Environment(\.commodoreSidebar) private var port

  var body: some View {
    if let buckets = port.state.buckets(faces, id: \.rawId) {
      ForEach(buckets, id: \.key) { bucket in
        CommodoreSectionHeader(section: bucket.section, collapsed: bucket.collapsed, count: bucket.rows.count, inset: inset)
        if !bucket.collapsed {
          if bucket.rows.isEmpty {
            Text(CommodoreSidebarStrings().empty)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.tertiary)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, inset)
              .padding(.vertical, 6)
          } else {
            ForEach(bucket.rows) { row($0) }
          }
        }
      }
    } else {
      ForEach(faces) { row($0) }
    }
  }
}

private struct CommodoreSectionHeader: View {
  let section: CommodoreSidebarSection?
  let collapsed: Bool
  let count: Int
  let inset: CGFloat

  @Environment(\.commodoreSidebar) private var port
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var name: String { section?.name ?? CommodoreSidebarStrings().none }

  var body: some View {
    let ko = FleetAppLanguage.isKorean
    Button {
      _ = port.run(.collapse(sectionId: section?.id, collapsed: !collapsed))
    } label: {
      HStack(spacing: 6) {
        Text(name)
          .fleetFont(.footnote, weight: .semibold)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        if collapsed {
          Text("\(count)").fleetFont(.caption1).monospacedDigit().foregroundStyle(FleetPalette.tertiary)
        }
        Spacer(minLength: 4)
        Image(systemName: "chevron.right")
          .font(.system(size: 11, weight: .semibold))
          .rotationEffect(.degrees(collapsed ? 0 : 90))
          .foregroundStyle(FleetPalette.tertiary)
      }
      .foregroundStyle(FleetPalette.secondary)
      .padding(.horizontal, inset)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!port.canEdit)
    .contextMenu {
      if let section { CommodoreSectionMenuItems(section: section) }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(name)
    .accessibilityValue(collapsed ? (ko ? "접힘, \(count)명" : "Collapsed, \(count)") : (ko ? "펼침" : "Expanded"))
    .accessibilityAddTraits([.isHeader, .isButton])
    .accessibilityIdentifier("commodoreSection_\(section?.id ?? "none")")
  }
}

private struct CommodoreSectionMenuItems: View {
  let section: CommodoreSidebarSection
  @Environment(\.commodoreSidebar) private var port
  @Environment(\.commodoreSectionActions) private var actions

  var body: some View {
    if port.canEdit, let actions {
      let strings = CommodoreSidebarStrings()
      let sections = port.state.sections
      Button { actions.rename(section) } label: { Label(strings.rename, systemImage: "pencil") }
      Button { _ = port.run(.reorder(sectionId: section.id, up: true)) } label: { Label(strings.up, systemImage: "chevron.up") }
        .disabled(port.isBusy || sections.first?.id == section.id)
      Button { _ = port.run(.reorder(sectionId: section.id, up: false)) } label: { Label(strings.down, systemImage: "chevron.down") }
        .disabled(port.isBusy || sections.last?.id == section.id)
      Button { actions.create(nil, section.id) } label: { Label(strings.createBelow, systemImage: "plus") }
        .disabled(port.isBusy)
      Divider()
      Button(role: .destructive) { actions.delete(section) } label: { Label(strings.delete, systemImage: "trash") }
    }
  }
}

/// The failed save's message; the list itself is already back to the saved order.
struct CommodoreSidebarFailureNotice: View {
  @Environment(\.commodoreSidebar) private var port

  var body: some View {
    if let failure = port.failure {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: "exclamationmark.triangle.fill")
          .foregroundStyle(FleetPalette.coral)
          .accessibilityHidden(true)
        Text(CommodoreSidebarStrings().failure(failure))
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.text)
          .frame(maxWidth: .infinity, alignment: .leading)
        Button(CommodoreSidebarStrings().dismiss, action: port.clearFailure)
          .fleetFont(.footnote, weight: .semibold)
      }
      .padding(12)
      .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .padding(.horizontal, 14)
      .padding(.vertical, 6)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("commodoreSidebarFailure")
    }
  }
}

// MARK: - Row menu

private struct CommodoreRowMenu: ViewModifier {
  let rowId: String
  let isCommodore: Bool
  let lastAt: Double?
  @Environment(\.commodoreSidebar) private var port
  @Environment(\.commodoreRowActions) private var actions
  @Environment(\.commodoreSectionActions) private var sectionActions

  func body(content: Content) -> some View {
    content
      .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 18, style: .continuous))
      .contextMenu {
      if let lastAt, lastAt > 0 {
        Text((FleetAppLanguage.isKorean ? "마지막 대화 " : "Last message ") + MobileHomeFormatting.relativeTimestamp(milliseconds: lastAt))
      }
      if port.canEdit, let actions {
        let strings = CommodoreSidebarStrings()
        if port.state.supportsSections, let sectionActions {
          let current = port.state.sectionId(of: rowId)
          Menu {
            ForEach(port.state.sections) { section in
              destination(section.name, id: section.id, current: current)
            }
            destination(strings.none, id: nil, current: current)
            Divider()
            Button { sectionActions.create(rowId, nil) } label: { Label(strings.create, systemImage: "plus") }
          } label: {
            Label(strings.move, systemImage: "folder")
          }
          .disabled(port.isBusy)
        }
        Button(action: actions.reorder) { Label(strings.reorder, systemImage: "arrow.up.arrow.down") }
        if isCommodore {
          Divider()
          Button { actions.settings(rowId) } label: { Label(strings.settings, systemImage: "gearshape") }
          Button { actions.createTaskForce(rowId) } label: { Label(strings.createTaskForce, systemImage: "person.3") }
          Button { actions.addTheater(rowId) } label: { Label(strings.addTheater, systemImage: "folder.badge.plus") }
          Divider()
          Button(role: .destructive) { actions.delete(rowId) } label: { Label(strings.deleteCommodore, systemImage: "trash") }
        }
      }
    }
  }

  private func destination(_ name: String, id: String?, current: String?) -> some View {
    Button {
      if id != current { _ = port.run(.move(rowId: rowId, sectionId: id)) }
    } label: {
      if id == current { Label(name, systemImage: "checkmark") } else { Text(name) }
    }
  }
}

extension View {
  func commodoreRowMenu(_ rowId: String, isCommodore: Bool = true, lastAt: Double? = nil) -> some View {
    modifier(CommodoreRowMenu(rowId: rowId, isCommodore: isCommodore, lastAt: lastAt))
  }
}

// MARK: - Section name and delete dialogs

/// Owns the section dialogs for the surface it wraps. A sheet needs its own, or its dialogs would open underneath.
struct CommodoreSectionEditing: ViewModifier {
  @Environment(\.commodoreSidebar) private var port
  @State private var renaming: CommodoreSidebarSection?
  @State private var name = ""
  @State private var deleting: CommodoreSidebarSection?

  private func present<Value>(_ value: Binding<Value?>) -> Binding<Bool> {
    Binding(get: { value.wrappedValue != nil }, set: { if !$0 { value.wrappedValue = nil } })
  }

  private func edit(_ section: CommodoreSidebarSection) {
    name = section.name
    renaming = section
  }

  func body(content: Content) -> some View {
    let strings = CommodoreSidebarStrings()
    content
      .environment(\.commodoreSectionActions, !port.canEdit ? nil : CommodoreSectionActions(
        create: { rowId, afterId in
          let title = strings.defaultName
          guard let save = port.run(.create(name: title, afterId: afterId, rowId: rowId)) else { return }
          Task {
            // Like the Console, a new section asks for its name right away.
            if let id = await save.value?.createdSectionId {
              edit(CommodoreSidebarSection(id: id, name: title, collapsed: false))
            }
          }
        },
        rename: edit,
        delete: { deleting = $0 }
      ))
      .alert(strings.rename, isPresented: present($renaming), presenting: renaming) { section in
        TextField(strings.defaultName, text: $name)
        Button(strings.cancel, role: .cancel) {}
        Button(strings.save) {
          var next = name.trimmingCharacters(in: .whitespacesAndNewlines)
          while next.utf16.count > CommodoreSidebarLayout.maxSectionNameLength { next.removeLast() }
          if !next.isEmpty, next != section.name { _ = port.run(.rename(sectionId: section.id, name: next)) }
        }
      }
      .alert(strings.delete, isPresented: present($deleting), presenting: deleting) { section in
        Button(strings.cancel, role: .cancel) {}
        Button(strings.delete, role: .destructive) { _ = port.run(.delete(sectionId: section.id)) }
      } message: { section in
        Text(strings.deleteQuestion(section.name))
      }
  }
}

// MARK: - Reorder sheet

enum CommodoreReorderItem: Identifiable {
  case header(CommodoreSidebarSection?)
  case row(TaskForceHomeFace)
  /// Stands in an empty section. A list only accepts a drop where a movable row is, so a header alone takes none.
  case slot(CommodoreSidebarSection?)

  var id: String {
    switch self {
    case .header(let section): "section:\(section?.id ?? "none")"
    case .row(let face): face.id
    case .slot(let section): "slot:\(section?.id ?? "none")"
    }
  }

  var isHeader: Bool {
    if case .header = self { return true }
    return false
  }

  var face: TaskForceHomeFace? {
    if case .row(let face) = self { return face }
    return nil
  }

  static func items(_ faces: [TaskForceHomeFace], state: CommodoreSidebarState) -> [CommodoreReorderItem] {
    guard let buckets = state.buckets(faces, id: \.rawId) else { return faces.map(Self.row) }
    return buckets.flatMap { [.header($0.section)] + ($0.rows.isEmpty ? [.slot($0.section)] : $0.rows.map(Self.row)) }
  }

  /// The write for one drag. A row belongs to the header above it, and sits beside its nearest neighbor there.
  static func command(moving source: Int, to destination: Int, in items: [CommodoreReorderItem],
                      state: CommodoreSidebarState) -> CommodoreSidebarCommand? {
    guard items.indices.contains(source), let moved = items[source].face,
          destination != source, destination != source + 1 else { return nil }
    var next = items
    next.move(fromOffsets: IndexSet(integer: source), toOffset: destination)
    guard var at = next.firstIndex(where: { $0.id == moved.id }) else { return nil }
    if at == 0, !state.sections.isEmpty {
      next.swapAt(0, 1) // dropped above the first header: the top of that section
      at = 1
    }
    var sectionId: String?
    for item in next[..<at].reversed() {
      if case .header(let section) = item { sectionId = section?.id; break }
    }
    let below = next.indices.contains(at + 1) ? next[at + 1].face : nil
    let above = at > 0 ? next[at - 1].face : nil
    return state.moveCommand(
      rowId: moved.rawId, sectionId: sectionId, targetId: (below ?? above)?.rawId, after: below == nil,
      visible: items.compactMap { $0.face?.rawId }
    )
  }
}

/// Drag to change the order or the section. Each drop is saved on its own, like a Console drag.
struct CommodoreReorderSheet<Avatar: View>: View {
  let commodores: [CommodoreSummary]
  let taskForces: [TaskForceSummary]
  let avatarBook: [String: MongleLook]
  let avatar: (CommodoreSummary) -> Avatar
  let onClose: () -> Void

  @Environment(\.commodoreSidebar) private var port

  var body: some View {
    NavigationStack { ReorderList(sheet: self).modifier(CommodoreSectionEditing()) }
      .accessibilityIdentifier("commodoreReorderSheet")
  }

  private struct ReorderList: View {
    let sheet: CommodoreReorderSheet
    @Environment(\.commodoreSidebar) private var port
    @Environment(\.commodoreSectionActions) private var sectionActions

    var body: some View {
      let strings = CommodoreSidebarStrings()
      let items = CommodoreReorderItem.items(port.faces(sheet.commodores, sheet.taskForces), state: port.state)
      List {
        CommodoreSidebarFailureNotice()
          .listRowInsets(EdgeInsets())
          .listRowSeparator(.hidden)
          .moveDisabled(true)
        ForEach(items) { item in
          content(item, strings: strings)
            .moveDisabled(item.isHeader || port.isBusy || !port.canEdit)
        }
        .onMove { offsets, destination in
          guard let source = offsets.first,
                let command = CommodoreReorderItem.command(moving: source, to: destination, in: items, state: port.state)
          else { return }
          _ = port.run(command)
        }
      }
      .listStyle(.plain)
      .environment(\.editMode, .constant(.active))
      .navigationTitle(strings.reorder)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if port.state.supportsSections, let sectionActions {
          ToolbarItem(placement: .topBarLeading) {
            Button { sectionActions.create(nil, nil) } label: { Image(systemName: "folder.badge.plus") }
              .disabled(port.isBusy)
              .accessibilityLabel(strings.create)
              .accessibilityIdentifier("commodoreReorderCreateSection")
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(strings.done, action: sheet.onClose).accessibilityIdentifier("commodoreReorderDone")
        }
      }
    }

    @ViewBuilder
    private func content(_ item: CommodoreReorderItem, strings: CommodoreSidebarStrings) -> some View {
      switch item {
      case .header(let section):
        HStack {
          Text(section?.name ?? strings.none)
            .fleetFont(.footnote, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
            .accessibilityAddTraits(.isHeader)
          Spacer(minLength: 8)
          if let section {
            Menu { CommodoreSectionMenuItems(section: section) } label: {
              Image(systemName: "ellipsis").frame(width: 44, height: 32).contentShape(Rectangle())
            }
            .accessibilityLabel(strings.actions(section.name))
          }
        }
      case .slot:
        Text(strings.dropHere).fleetFont(.footnote).foregroundStyle(FleetPalette.tertiary)
      case .row(.commodore(let commodore)):
        HStack(spacing: 12) {
          sheet.avatar(commodore)
            .frame(width: 44, height: 44)
            .scaleEffect(32.0 / 44.0)
            .frame(width: 32, height: 32)
            .accessibilityHidden(true)
          Text(commodore.displayName).fleetFont(.body).lineLimit(2)
        }
      case .row(.taskForce(let room)):
        HStack(spacing: 12) {
          TaskForceAvatarStack(members: room.members, avatarBook: sheet.avatarBook, judging: [], size: 32)
            .accessibilityHidden(true)
          Text(room.name).fleetFont(.body).lineLimit(2)
        }
      }
    }
  }
}

// MARK: - Host

enum CommodoreManageRoute: Identifiable, Equatable {
  case settings(String), theaters(String), addTheater(String), delete(String), reorder

  var id: String { "\(self)" }
}

/// Gives the lists below it their row menu and presents what the menu opens.
struct CommodoreManagement<Avatar: View>: ViewModifier {
  let session: ConsoleSessionHandle
  let commodores: [CommodoreSummary]
  let taskForces: [TaskForceSummary]
  let avatarBook: [String: MongleLook]
  let avatar: (CommodoreSummary) -> Avatar
  @Binding var route: CommodoreManageRoute?
  let onCreateTaskForce: (String) -> Void

  @Environment(\.commodoreSidebar) private var port

  func body(content: Content) -> some View {
    content
      .modifier(CommodoreSectionEditing())
      .environment(\.commodoreRowActions, !port.canEdit ? nil : CommodoreRowActions(
        settings: { route = .settings($0) },
        createTaskForce: onCreateTaskForce,
        addTheater: { route = .addTheater($0) },
        delete: { route = .delete($0) },
        reorder: { route = .reorder }
      ))
      .sheet(item: $route) { route in
        let close = { self.route = nil }
        switch route {
        case .settings(let id):
          CommodoreManageSheet(session: session, commodoreId: id, onClose: close)
        case .theaters(let id):
          CommodoreManageSheet(session: session, commodoreId: id, focus: .theaters, onClose: close)
        case .addTheater(let id):
          CommodoreManageSheet(session: session, commodoreId: id, focus: .theaters, startsAddingTheater: true, onClose: close)
        case .delete(let id):
          CommodoreDeleteSheet(session: session, commodoreId: id, onClose: close)
        case .reorder:
          CommodoreReorderSheet(commodores: commodores, taskForces: taskForces, avatarBook: avatarBook,
                                avatar: avatar, onClose: close)
        }
      }
      .onChange(of: session.sessionKey) { _, _ in route = nil }
  }
}
