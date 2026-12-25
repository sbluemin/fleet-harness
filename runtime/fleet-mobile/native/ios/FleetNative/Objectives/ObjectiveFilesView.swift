import SwiftUI
import UIKit

enum SharedFolderLoadState: Equatable {
  case loading
  case loaded(SharedFolderList)
  case failed(String)
}

enum ObjectiveViewerTarget: Identifiable, Equatable {
  case result(ObjectiveResultItem)
  case sharedFile(SharedFolderEntry)
  case attachment(ObjectiveAttachment)
  case video(ObjectiveSealVideo)

  var id: String {
    switch self {
    case .result(let item): return "result:\(item.id)"
    case .sharedFile(let entry): return "shared:\(entry.path)"
    case .attachment(let attachment): return "attachment:\(attachment.id)"
    case .video(let video): return "video:\(video.id)"
    }
  }

  var usesDarkChrome: Bool {
    switch self {
    case .result(let item): return item.kind == .evidence && item.isImageEvidence
    case .sharedFile(let entry): return ObjectiveFilesContract.isPreviewable(entry) && entry.kind == .image
    case .attachment, .video: return true
    }
  }
}

// MARK: - Result Labels

extension ObjectiveResultItem {
  var symbolName: String {
    switch kind {
    case .pr: return "arrow.triangle.pull"
    case .evidence: return isImageEvidence ? "photo" : "doc.text"
    case .artifact, .unknown: return "link"
    }
  }
}

extension ObjectiveStrings {
  func resultTitle(for entry: ObjectiveResultItem) -> String {
    if let label = entry.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
      return label
    }
    switch entry.kind {
    case .pr:
      return entry.observation?.title ?? entry.prReference ?? entry.url ?? untitledArtifact
    case .evidence:
      return entry.name ?? untitledArtifact
    case .artifact, .unknown:
      return entry.url ?? untitledArtifact
    }
  }

  func resultSubtitle(for entry: ObjectiveResultItem) -> String? {
    switch entry.kind {
    case .pr:
      var parts: [String] = []
      if let ref = entry.prReference { parts.append(ref) }
      if let state = entry.observation?.state { parts.append(prStateLabel(state)) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .evidence:
      var parts: [String] = []
      if entry.label != nil, let name = entry.name { parts.append(name) }
      if let bytes = entry.bytes { parts.append(formatBytes(bytes)) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .artifact, .unknown:
      return entry.label != nil ? entry.url : nil
    }
  }
}

// MARK: - Shared Folder Section

struct ObjectiveSharedFolderSectionView: View {
  let state: SharedFolderLoadState
  let strings: ObjectiveStrings
  var showHeader: Bool = true
  let onRetry: () -> Void
  let onOpenEntry: (SharedFolderEntry) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if showHeader {
        HStack {
          Text(strings.sharedFolderTitle)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
          Spacer()
          if case .loaded(let list) = state {
            Text("\(list.entries.count)")
              .fleetText(.aux)
              .monospacedDigit()
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.bottom, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
      }

      switch state {
      case .loading:
        HStack(spacing: 10) {
          ProgressView()
            .controlSize(.small)
          Text(strings.sharedFolderLoading)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, 12)
        .accessibilityIdentifier("objectiveSharedFolderLoading")

      case .failed(let message):
        HStack(spacing: 10) {
          Image(systemName: "exclamationmark.triangle")
            .foregroundStyle(FleetPalette.secondary)
            .accessibilityHidden(true)
          Text(message)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.text)
          Spacer(minLength: 4)
          Button(strings.retry, action: onRetry)
            .fleetText(.aux, weight: .medium)
        }
        .padding(.horizontal, FleetSpace.l)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
        .padding(.horizontal, FleetSpace.screen)
        .padding(.bottom, FleetSpace.s)

      case .loaded(let list):
        if list.entries.isEmpty {
          if showHeader {
            HStack(spacing: 10) {
              Image(systemName: "folder")
                .foregroundStyle(FleetPalette.secondary)
                .accessibilityHidden(true)
              Text(strings.sharedFolderEmpty)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
            }
            .padding(.horizontal, FleetSpace.screen)
            .padding(.vertical, 10)
            .accessibilityIdentifier("objectiveSharedFolderEmpty")
          } else {
            Text(strings.noneLabel)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, FleetSpace.screen)
              .padding(.vertical, 8)
              .accessibilityIdentifier("objectiveSharedFolderEmpty")
          }
        } else {
          if list.truncated {
            Text(strings.sharedFolderTruncated)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, FleetSpace.screen)
              .padding(.bottom, 6)
          }
          let groups = ObjectiveFilesContract.groupSharedFolderEntries(list.entries)
          ForEach(groups) { group in
            Text(strings.sharedGroupLabel(group.id))
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, FleetSpace.screen)
              .padding(.top, 8)
              .padding(.bottom, 4)

            ForEach(Array(group.entries.enumerated()), id: \.element.id) { index, entry in
              Button {
                onOpenEntry(entry)
              } label: {
                HStack(alignment: .center, spacing: 10) {
                  Image(systemName: sharedSymbol(for: group.id))
                    .font(.subheadline)
                    .foregroundStyle(FleetPalette.secondary)
                    .frame(width: 28, height: 28)
                    .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                    .accessibilityHidden(true)

                  VStack(alignment: .leading, spacing: 3) {
                    Text(entry.fileName)
                      .fleetText(.body, weight: .medium)
                      .foregroundStyle(FleetPalette.text)
                      .multilineTextAlignment(.leading)
                      .fixedSize(horizontal: false, vertical: true)

                    let subtitle = sharedSubtitle(for: entry)
                    if !subtitle.isEmpty {
                      Text(subtitle)
                        .fleetText(.aux)
                        .foregroundStyle(FleetPalette.secondary)
                        .lineLimit(2)
                    }
                  }

                  Spacer(minLength: 4)

                  Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(FleetPalette.secondary)
                    .accessibilityHidden(true)
                }
                .padding(.horizontal, FleetSpace.screen)
                .padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .accessibilityLabel(strings.fileViewerOpenAccessibility(entry.fileName))
              .accessibilityIdentifier("sharedEntry:\(entry.path)")

              if index < group.entries.count - 1 {
                Rectangle()
                  .fill(MobileHomePalette.hairline)
                  .frame(height: 1)
                  .padding(.leading, 54)
              }
            }
          }
        }
      }
    }
    .padding(.top, showHeader ? 12 : 4)
    .padding(.bottom, 4)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("objectiveSharedFolderSection")
  }

  private func sharedSymbol(for group: SharedFolderGroupId) -> String {
    switch group {
    case .image: return "photo"
    case .doc: return "doc.text"
    case .data: return "curlybraces"
    case .log: return "doc.plaintext"
    case .code: return "chevron.left.forwardslash.chevron.right"
    case .other: return "doc"
    }
  }

  private func sharedSubtitle(for entry: SharedFolderEntry) -> String {
    var parts: [String] = []
    if let dir = entry.parentDir { parts.append(dir) }
    parts.append(strings.formatBytes(entry.bytes))
    if !ObjectiveFilesContract.isPreviewable(entry) {
      parts.append(strings.sharedNoPreview)
    }
    return parts.joined(separator: " · ")
  }
}

// MARK: - File & Result Viewer Sheet

struct ObjectiveFileViewerSheet: View {
  let objectiveId: String
  let target: ObjectiveViewerTarget
  let items: [ObjectiveViewerTarget]
  let missionNumberLookup: ((String?) -> Int?)?
  let transport: (any ObjectiveFileTransport)?
  let strings: ObjectiveStrings
  let onDismiss: () -> Void

  @State private var currentIndex: Int

  init(
    objectiveId: String,
    target: ObjectiveViewerTarget,
    items: [ObjectiveViewerTarget] = [],
    missionNumberLookup: ((String?) -> Int?)? = nil,
    transport: (any ObjectiveFileTransport)?,
    strings: ObjectiveStrings,
    onDismiss: @escaping () -> Void
  ) {
    self.objectiveId = objectiveId
    self.target = target
    let resolvedItems = items.isEmpty ? [target] : items
    self.items = resolvedItems
    self.missionNumberLookup = missionNumberLookup
    self.transport = transport
    self.strings = strings
    self.onDismiss = onDismiss
    let initial = resolvedItems.firstIndex(of: target) ?? 0
    _currentIndex = State(initialValue: initial)
  }

  private var activeTarget: ObjectiveViewerTarget {
    guard !items.isEmpty else { return target }
    let clamped = min(max(0, currentIndex), items.count - 1)
    return items[clamped]
  }

  private var hasSiblings: Bool {
    items.count > 1
  }

  var body: some View {
    VStack(spacing: 0) {
      if hasSiblings {
        viewerNavigationStrip
      }
      viewerContent(for: activeTarget)
        .id(activeTarget.id)
    }
  }

  private var viewerNavigationStrip: some View {
    let dark = activeTarget.usesDarkChrome
    let canPrev = currentIndex > 0
    let canNext = currentIndex < items.count - 1
    return HStack(spacing: 12) {
      Button {
        if canPrev { currentIndex -= 1 }
      } label: {
        Label(strings.fileViewerPreviousAction, systemImage: "chevron.left")
          .labelStyle(.iconOnly)
          .font(.subheadline.weight(.semibold))
          .frame(width: 34, height: 30)
      }
      .disabled(!canPrev)
      .foregroundStyle(dark ? .white.opacity(canPrev ? 1 : 0.35) : (canPrev ? FleetPalette.text : FleetPalette.secondary))
      .accessibilityLabel(strings.fileViewerPreviousAction)
      .accessibilityIdentifier("objectiveFileViewerPrev")

      Spacer(minLength: 4)

      Text("\(currentIndex + 1) / \(items.count)")
        .fleetText(.aux, weight: .medium)
        .monospacedDigit()
        .foregroundStyle(dark ? .white : FleetPalette.text)
        .accessibilityIdentifier("objectiveFileViewerCounter")

      Spacer(minLength: 4)

      Button {
        if canNext { currentIndex += 1 }
      } label: {
        Label(strings.fileViewerNextAction, systemImage: "chevron.right")
          .labelStyle(.iconOnly)
          .font(.subheadline.weight(.semibold))
          .frame(width: 34, height: 30)
      }
      .disabled(!canNext)
      .foregroundStyle(dark ? .white.opacity(canNext ? 1 : 0.35) : (canNext ? FleetPalette.text : FleetPalette.secondary))
      .accessibilityLabel(strings.fileViewerNextAction)
      .accessibilityIdentifier("objectiveFileViewerNext")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(dark ? Color.black.opacity(0.88) : MobileHomePalette.elevatedSurface)
    .overlay(alignment: .bottom) {
      Rectangle()
        .fill(dark ? Color.white.opacity(0.14) : MobileHomePalette.hairline)
        .frame(height: 1)
    }
  }

  @ViewBuilder
  private func viewerContent(for viewerTarget: ObjectiveViewerTarget) -> some View {
    switch viewerTarget {
    case .result(let item):
      switch item.kind {
      case .pr:
        ExternalResultViewerView(
          title: item.label ?? item.observation?.title ?? item.prReference ?? strings.untitledArtifact,
          subtitle: prSubtitle(item),
          badges: prMetaBadges(item),
          errorDetail: prErrorDetail(item),
          note: item.note,
          notice: nil,
          rawURL: item.url ?? "",
          pairedOrigin: transport?.consoleOrigin,
          openLabel: strings.fileViewerOpenPr,
          strings: strings,
          onDismiss: onDismiss
        )
      case .artifact, .unknown:
        ExternalResultViewerView(
          title: item.label ?? strings.untitledArtifact,
          subtitle: "Artifact",
          badges: linkedMissionBadge(item).map { [$0] } ?? [],
          errorDetail: nil,
          note: item.note,
          notice: strings.fileViewerArtifactNotice,
          rawURL: item.url ?? "",
          pairedOrigin: transport?.consoleOrigin,
          openLabel: strings.fileViewerOpenLink,
          strings: strings,
          onDismiss: onDismiss
        )
      case .evidence:
        if item.isImageEvidence {
          RemoteImageResultViewerView(
            title: item.label ?? item.name ?? strings.untitledArtifact,
            subtitle: evidenceSubtitle(item),
            fileName: item.name ?? "evidence.png",
            route: .resultFile(objectiveId: objectiveId, resultId: item.id, evidenceId: item.evidenceId),
            transport: transport,
            strings: strings,
            onDismiss: onDismiss
          )
        } else {
          RemoteTextResultViewerView(
            title: item.label ?? item.name ?? strings.untitledArtifact,
            subtitle: evidenceSubtitle(item),
            fileName: item.name ?? "evidence.txt",
            plainOnly: false,
            fetchMode: .evidence(.resultFile(objectiveId: objectiveId, resultId: item.id, evidenceId: item.evidenceId)),
            transport: transport,
            strings: strings,
            onDismiss: onDismiss
          )
        }
      }

    case .sharedFile(let entry):
      let subtitle = sharedHeaderSubtitle(entry)
      if !ObjectiveFilesContract.isPreviewable(entry) {
        NonPreviewableSharedFileView(
          title: entry.fileName,
          subtitle: subtitle,
          objectiveId: objectiveId,
          entry: entry,
          transport: transport,
          strings: strings,
          onDismiss: onDismiss
        )
      } else if entry.kind == .image {
        RemoteImageResultViewerView(
          title: entry.fileName,
          subtitle: subtitle,
          fileName: entry.fileName,
          route: .sharedFile(objectiveId: objectiveId, relativePath: entry.path, download: false),
          transport: transport,
          strings: strings,
          onDismiss: onDismiss
        )
      } else {
        let lower = entry.fileName.lowercased()
        let plainOnly = !(lower.hasSuffix(".md") || lower.hasSuffix(".markdown") || lower.hasSuffix(".json"))
        RemoteTextResultViewerView(
          title: entry.fileName,
          subtitle: subtitle,
          fileName: entry.fileName,
          plainOnly: plainOnly,
          fetchMode: .shared(objectiveId: objectiveId, entry: entry),
          transport: transport,
          strings: strings,
          onDismiss: onDismiss
        )
      }

    case .video(let video):
      ObjectiveVideoViewerView(objectiveId: objectiveId, video: video, transport: transport, strings: strings, onDismiss: onDismiss)

    case .attachment(let attachment):
      RemoteImageResultViewerView(
        title: strings.briefAttachmentBadge(attachment.n),
        subtitle: attachmentSubtitle(attachment),
        fileName: attachment.name.isEmpty ? "image-\(attachment.n).png" : attachment.name,
        route: .attachmentFile(objectiveId: objectiveId, attachmentId: attachment.id),
        transport: transport,
        strings: strings,
        onDismiss: onDismiss
      )
    }
  }

  private func prSubtitle(_ item: ObjectiveResultItem) -> String {
    var parts: [String] = []
    if let ref = item.prReference { parts.append(ref) }
    if let state = item.observation?.state { parts.append(strings.prStateLabel(state)) }
    if let checkedAt = item.observation?.checkedAt, let time = strings.formatTimestamp(checkedAt) {
      parts.append(time)
    }
    return parts.joined(separator: " · ")
  }

  private func linkedMissionBadge(_ item: ObjectiveResultItem) -> String? {
    guard let number = missionNumberLookup?(item.sourceMissionId) else { return nil }
    return strings.prLinkedMissionBadge(number)
  }

  private func prMetaBadges(_ item: ObjectiveResultItem) -> [String] {
    var badges: [String] = []
    if item.observation?.stale == true {
      badges.append(strings.prStaleBadge)
    }
    if let linked = linkedMissionBadge(item) {
      badges.append(linked)
    }
    return badges
  }

  private func prErrorDetail(_ item: ObjectiveResultItem) -> String? {
    guard let obs = item.observation, obs.state == "error" || obs.errorCode != nil else { return nil }
    let codeText = obs.errorCode.map { strings.prErrorCodeLabel($0) } ?? strings.prStateLabel("error")
    if let last = obs.lastSuccess {
      let lastLabel = strings.prStateLabel(last.state)
      return strings.isKorean ? "\(codeText) · 이전 상태: \(lastLabel)" : "\(codeText) · Last known: \(lastLabel)"
    }
    return codeText
  }

  private func attachmentSubtitle(_ attachment: ObjectiveAttachment) -> String {
    var parts: [String] = []
    if !attachment.name.isEmpty { parts.append(attachment.name) }
    if attachment.bytes > 0 { parts.append(strings.formatBytes(attachment.bytes)) }
    if let w = attachment.width, let h = attachment.height { parts.append("\(w)×\(h)") }
    return parts.joined(separator: " · ")
  }

  private func evidenceSubtitle(_ item: ObjectiveResultItem) -> String {
    var parts: [String] = []
    if item.label != nil, let name = item.name { parts.append(name) }
    if let bytes = item.bytes { parts.append(strings.formatBytes(bytes)) }
    if let w = item.width, let h = item.height { parts.append("\(w)×\(h)") }
    return parts.joined(separator: " · ")
  }

  private func sharedHeaderSubtitle(_ entry: SharedFolderEntry) -> String {
    var parts: [String] = []
    if entry.path != entry.fileName { parts.append(entry.path) }
    parts.append(strings.formatBytes(entry.bytes))
    return parts.joined(separator: " · ")
  }
}

// MARK: - External Result (PR / Artifact)

private struct ExternalResultViewerView: View {
  let title: String
  let subtitle: String
  let badges: [String]
  let errorDetail: String?
  let note: String?
  let notice: String?
  let rawURL: String
  let pairedOrigin: String?
  let openLabel: String
  let strings: ObjectiveStrings
  let onDismiss: () -> Void

  @Environment(\.openURL) private var openURL

  private var safeURL: URL? {
    ObjectiveFilesContract.safeExternalResultURL(rawURL, pairedConsoleOrigin: pairedOrigin)
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if !subtitle.isEmpty {
            Text(subtitle)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          if !badges.isEmpty {
            HStack(spacing: 6) {
              ForEach(badges, id: \.self) { badge in
                Text(badge)
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.secondary)
              }
            }
          }
          if let errorDetail, !errorDetail.isEmpty {
            Label(errorDetail, systemImage: "exclamationmark.triangle")
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.coral)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }
          if let note = note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
            Text(note)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.text)
          }
          if let notice, !notice.isEmpty {
            Text(notice)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .padding(12)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
          }
          Text(safeURL?.absoluteString ?? rawURL)
            .font(.system(.footnote, design: .monospaced))
            .foregroundStyle(FleetPalette.secondary)
            .textSelection(.enabled)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MobileHomePalette.subtleFill.opacity(0.7), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

          if let safeURL {
            Button {
              openURL(safeURL)
            } label: {
              Label(openLabel, systemImage: "safari")
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: false))
            .accessibilityIdentifier("objectiveExternalOpenButton")
          } else {
            Text(strings.fileViewerUnsafeLink)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.coral)
          }
        }
        .padding(16)
      }
      .background(MobileHomePalette.canvas)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(strings.fileViewerClose, action: onDismiss)
            .accessibilityIdentifier("objectiveFileViewerClose")
        }
      }
    }
  }
}

// MARK: - Remote Image Viewer

struct ZoomableFileImage: View {
  let image: UIImage
  @State private var scale: CGFloat = 1
  @State private var steadyScale: CGFloat = 1
  @State private var offset: CGSize = .zero
  @State private var steadyOffset: CGSize = .zero

  var body: some View {
    GeometryReader { _ in
      Image(uiImage: image)
        .resizable()
        .scaledToFit()
        .scaleEffect(scale)
        .offset(offset)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .gesture(
          MagnificationGesture()
            .onChanged { value in
              scale = min(max(steadyScale * value, 1), 4)
            }
            .onEnded { _ in
              steadyScale = scale
              if scale <= 1.01 {
                scale = 1
                steadyScale = 1
                offset = .zero
                steadyOffset = .zero
              }
            }
        )
        .simultaneousGesture(
          DragGesture()
            .onChanged { value in
              guard scale > 1.01 else { return }
              offset = CGSize(
                width: steadyOffset.width + value.translation.width,
                height: steadyOffset.height + value.translation.height
              )
            }
            .onEnded { _ in
              steadyOffset = offset
            }
        )
        .onTapGesture(count: 2) {
          withAnimation(.easeInOut(duration: 0.2)) {
            if scale > 1.1 {
              scale = 1
              steadyScale = 1
              offset = .zero
              steadyOffset = .zero
            } else {
              scale = 2.5
              steadyScale = 2.5
            }
          }
        }
    }
  }
}

private struct RemoteImageResultViewerView: View {
  let title: String
  let subtitle: String
  let fileName: String
  let route: ObjectiveFileRoute
  let transport: (any ObjectiveFileTransport)?
  let strings: ObjectiveStrings
  let onDismiss: () -> Void

  @State private var isLoading = true
  @State private var rawData: Data?
  @State private var decodedImage: UIImage?
  @State private var errorMessage: String?
  @State private var reloadTick = 0
  @State private var shareFileURL: URL?

  var body: some View {
    ZStack(alignment: .top) {
      Color.black.ignoresSafeArea()

      if isLoading {
        VStack(spacing: 12) {
          ProgressView()
            .tint(.white)
          Text(strings.fileViewerLoading)
            .fleetText(.aux)
            .foregroundStyle(.white.opacity(0.85))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if let image = decodedImage {
        ZoomableFileImage(image: image)
      } else {
        VStack(spacing: 12) {
          Image(systemName: "exclamationmark.triangle")
            .font(.title2)
            .foregroundStyle(.white.opacity(0.8))
          Text(errorMessage ?? strings.fileViewerInvalidImage)
            .fleetText(.body)
            .foregroundStyle(.white.opacity(0.9))
            .multilineTextAlignment(.center)
          Button(strings.retry) {
            reloadTick += 1
          }
          .buttonStyle(.bordered)
          .tint(.white)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      }

      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 2) {
          Text(title)
            .fleetText(.body, weight: .medium)
            .foregroundStyle(.white)
            .lineLimit(1)
          if !subtitle.isEmpty {
            Text(subtitle)
              .fleetText(.aux)
              .foregroundStyle(.white.opacity(0.75))
              .lineLimit(1)
          }
        }
        Spacer(minLength: 8)
        if let rawData {
          Button {
            shareFileURL = ObjectiveFileExportHelper.writeTempExportFile(fileName: fileName, data: rawData)
          } label: {
            Image(systemName: "square.and.arrow.up")
              .foregroundStyle(.white)
              .frame(width: 36, height: 36)
          }
          .accessibilityLabel(strings.fileViewerShare)
        }
        Button(action: onDismiss) {
          Image(systemName: "xmark")
            .foregroundStyle(.white)
            .frame(width: 36, height: 36)
        }
        .accessibilityLabel(strings.fileViewerClose)
        .accessibilityIdentifier("objectiveFileViewerClose")
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .background(Color.black.opacity(0.65))
    }
    .task(id: "\(route.validatedPathAndQuery ?? "")#\(transport?.sessionKey ?? "")#\(reloadTick)") {
      await loadImage()
    }
    .sheet(item: Binding(
      get: { shareFileURL.map(ShareableFileURL.init(url:)) },
      set: { if $0 == nil { shareFileURL = nil } }
    )) { item in
      ObjectiveShareActivitySheet(url: item.url)
    }
  }

  private func loadImage() async {
    isLoading = true
    rawData = nil
    decodedImage = nil
    errorMessage = nil
    defer { isLoading = false }

    guard let transport, transport.isValid else {
      errorMessage = strings.unauthorizedDescription
      return
    }
    do {
      let response = try await transport.objectiveFileRead(route)
      guard !Task.isCancelled else { return }
      guard (200...299).contains(response.status) else {
        let code = ObjectiveFilesContract.parseServerErrorCode(response.body)
        errorMessage = strings.describeFileLoadError(code: code, httpStatus: response.status)
        return
      }
      guard !response.body.isEmpty, AttachmentWire.sniffImageFormat(response.body) != nil else {
        errorMessage = strings.fileViewerInvalidImage
        return
      }
      let decoded = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(
          from: response.body,
          maxPixelSize: AttachmentWire.lightboxMaxPixelSize
        )
      }.value
      guard !Task.isCancelled else { return }
      guard let decoded else {
        errorMessage = strings.fileViewerInvalidImage
        return
      }
      rawData = response.body
      decodedImage = decoded
    } catch is CancellationError {
      return
    } catch let clientError as ConsoleClientError {
      errorMessage = strings.describeTransientError(ObjectiveStateTransport.mapClientError(clientError))
    } catch {
      errorMessage = strings.describeFileLoadError(code: nil, httpStatus: nil)
    }
  }
}

// MARK: - Remote Text & Chunked Viewer

private enum ObjectiveTextFetchMode: Equatable {
  case evidence(ObjectiveFileRoute)
  case shared(objectiveId: String, entry: SharedFolderEntry)
}

private struct RemoteTextResultViewerView: View {
  let title: String
  let subtitle: String
  let fileName: String
  let plainOnly: Bool
  let fetchMode: ObjectiveTextFetchMode
  let transport: (any ObjectiveFileTransport)?
  let strings: ObjectiveStrings
  let onDismiss: () -> Void

  @State private var isLoading = true
  @State private var isLoadingMore = false
  @State private var rawAccumulator = Data()
  @State private var textContent: String?
  @State private var plainTextChunks: [String] = []
  @State private var nextOffset: Int?
  @State private var totalSize: Int?
  @State private var chunkVersion: String?
  @State private var errorMessage: String?
  @State private var fileChanged = false
  @State private var copied = false
  @State private var reloadTick = 0
  @State private var shareFileURL: URL?

  private var usesChunkedPlainRenderer: Bool {
    switch renderMode {
    case .plain:
      return true
    case .json:
      return rawAccumulator.count > 128 * 1024
    case .markdown:
      return false
    }
  }

  private var renderMode: ObjectiveTextRenderMode {
    ObjectiveFilesContract.textRenderMode(for: fileName, plainOnly: plainOnly)
  }

  private var taskIdentity: String {
    let modeKey: String
    switch fetchMode {
    case .evidence(let route): modeKey = route.validatedPathAndQuery ?? ""
    case .shared(let id, let entry): modeKey = "shared:\(id):\(entry.path):\(entry.bytes)"
    }
    return "\(modeKey)#\(transport?.sessionKey ?? "")#\(reloadTick)"
  }

  var body: some View {
    NavigationStack {
      Group {
        if isLoading {
          VStack(spacing: 12) {
            ProgressView()
            Text(strings.fileViewerLoading)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let textContent {
          VStack(spacing: 0) {
            if copied || errorMessage != nil || nextOffset != nil {
              HStack(spacing: 8) {
                Text(statusBannerText)
                  .fleetText(.aux)
                  .foregroundStyle(errorMessage != nil ? FleetPalette.coral : .secondary)
                  .frame(maxWidth: .infinity, alignment: .leading)
                if fileChanged {
                  Button(strings.fileViewerReload) {
                    reloadTick += 1
                  }
                  .fleetText(.aux, weight: .medium)
                } else if nextOffset != nil {
                  Button(isLoadingMore ? strings.fileViewerLoading : strings.fileViewerLoadMore) {
                    Task { await loadMore() }
                  }
                  .fleetText(.aux, weight: .medium)
                  .disabled(isLoadingMore)
                  .accessibilityIdentifier("objectiveSharedLoadMoreTop")
                }
              }
              .padding(.horizontal, FleetSpace.l)
              .padding(.vertical, 8)
              .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
              .padding(.horizontal, FleetSpace.screen)
              .padding(.bottom, FleetSpace.s)
            }

            ScrollView {
              if usesChunkedPlainRenderer {
                LazyVStack(alignment: .leading, spacing: 0) {
                  ForEach(Array(plainTextChunks.enumerated()), id: \.offset) { _, chunk in
                    Text(verbatim: chunk)
                      .font(.system(size: 13, design: .monospaced))
                      .foregroundStyle(FleetPalette.text)
                      .textSelection(.enabled)
                      .frame(maxWidth: .infinity, alignment: .leading)
                      .fixedSize(horizontal: false, vertical: true)
                  }

                  if nextOffset != nil {
                    Button {
                      Task { await loadMore() }
                    } label: {
                      Text(isLoadingMore ? strings.fileViewerLoading : strings.fileViewerLoadMore)
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .tint(.primary)
                    .disabled(isLoadingMore)
                    .padding(.top, 12)
                    .accessibilityIdentifier("objectiveSharedLoadMoreButton")
                  }
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
              } else {
                VStack(alignment: .leading, spacing: 12) {
                  switch renderMode {
                  case .markdown:
                    MarkdownProseView(
                      markdown: textContent,
                      fontSize: 15,
                      foreground: .primary,
                      labels: OpenUILabels(korean: strings.isKorean)
                    )
                  case .json:
                    MarkdownProseView(
                      markdown: fencedJSONBlock(textContent),
                      fontSize: 14,
                      foreground: .primary,
                      labels: OpenUILabels(korean: strings.isKorean)
                    )
                  case .plain:
                    EmptyView()
                  }

                  if nextOffset != nil {
                    Button {
                      Task { await loadMore() }
                    } label: {
                      Text(isLoadingMore ? strings.fileViewerLoading : strings.fileViewerLoadMore)
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .tint(.primary)
                    .disabled(isLoadingMore)
                    .accessibilityIdentifier("objectiveSharedLoadMoreButton")
                  }
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
              }
            }
          }
        } else {
          VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
              .font(.title2)
              .foregroundStyle(FleetPalette.secondary)
            Text(errorMessage ?? strings.describeFileLoadError(code: nil, httpStatus: nil))
              .fleetText(.body)
              .foregroundStyle(FleetPalette.text)
              .multilineTextAlignment(.center)
            Button(fileChanged ? strings.fileViewerReload : strings.retry) {
              reloadTick += 1
            }
            .buttonStyle(.bordered)
            .tint(.primary)
          }
          .padding(24)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .background(MobileHomePalette.canvas)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if let textContent {
          ToolbarItemGroup(placement: .topBarLeading) {
            Button {
              UIPasteboard.general.string = textContent
              copied = true
              Task {
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                copied = false
              }
            } label: {
              Image(systemName: copied ? "checkmark" : "doc.on.doc")
            }
            .accessibilityLabel(copied ? strings.fileViewerCopied : strings.fileViewerCopy)

            Button {
              let data = rawAccumulator.isEmpty ? Data(textContent.utf8) : rawAccumulator
              shareFileURL = ObjectiveFileExportHelper.writeTempExportFile(fileName: fileName, data: data)
            } label: {
              Image(systemName: "square.and.arrow.up")
            }
            .accessibilityLabel(strings.fileViewerShare)
          }
        }
        ToolbarItem(placement: .topBarTrailing) {
          Button(strings.fileViewerClose, action: onDismiss)
            .accessibilityIdentifier("objectiveFileViewerClose")
        }
      }
    }
    .task(id: taskIdentity) {
      await loadInitial()
    }
    .sheet(item: Binding(
      get: { shareFileURL.map(ShareableFileURL.init(url:)) },
      set: { if $0 == nil { shareFileURL = nil } }
    )) { item in
      ObjectiveShareActivitySheet(url: item.url)
    }
  }

  private var statusBannerText: String {
    if let errorMessage { return errorMessage }
    if copied { return strings.fileViewerCopied }
    if nextOffset != nil, let totalSize {
      return strings.fileViewerLoadedBytesLabel(loaded: rawAccumulator.count, total: totalSize)
    }
    return ""
  }

  private func loadInitial() async {
    isLoading = true
    isLoadingMore = false
    rawAccumulator = Data()
    textContent = nil
    plainTextChunks = []
    nextOffset = nil
    totalSize = nil
    chunkVersion = nil
    errorMessage = nil
    fileChanged = false
    defer { isLoading = false }

    guard let transport, transport.isValid else {
      errorMessage = strings.unauthorizedDescription
      return
    }
    do {
      switch fetchMode {
      case .evidence(let route):
        let response = try await transport.objectiveFileRead(route)
        guard !Task.isCancelled else { return }
        guard (200...299).contains(response.status) else {
          let code = ObjectiveFilesContract.parseServerErrorCode(response.body)
          errorMessage = strings.describeFileLoadError(code: code, httpStatus: response.status)
          return
        }
        rawAccumulator = response.body
        setDecodedText(String(decoding: response.body, as: UTF8.self))

      case .shared(let objectiveId, let entry):
        if entry.bytes > ObjectiveFilesContract.sharedChunkThresholdBytes {
          try await loadChunkAtZero(objectiveId: objectiveId, path: entry.path, transport: transport)
        } else {
          let response = try await transport.objectiveFileRead(
            .sharedFile(objectiveId: objectiveId, relativePath: entry.path, download: false)
          )
          guard !Task.isCancelled else { return }
          if response.status == 413 {
            try await loadChunkAtZero(objectiveId: objectiveId, path: entry.path, transport: transport)
          } else if !(200...299).contains(response.status) {
            let code = ObjectiveFilesContract.parseServerErrorCode(response.body)
            errorMessage = strings.describeFileLoadError(code: code, httpStatus: response.status)
          } else {
            rawAccumulator = response.body
            setDecodedText(String(decoding: response.body, as: UTF8.self))
          }
        }
      }
    } catch is CancellationError {
      return
    } catch let clientError as ConsoleClientError {
      errorMessage = strings.describeTransientError(ObjectiveStateTransport.mapClientError(clientError))
    } catch let loadError as ObjectiveLoadError {
      errorMessage = strings.describeTransientError(loadError)
    } catch {
      errorMessage = strings.describeFileLoadError(code: nil, httpStatus: nil)
    }
  }

  private func loadChunkAtZero(objectiveId: String, path: String, transport: any ObjectiveFileTransport) async throws {
    let chunkResp = try await transport.objectiveFileRead(
      .sharedChunk(objectiveId: objectiveId, relativePath: path, offset: 0, version: nil)
    )
    guard !Task.isCancelled else { return }
    guard (200...299).contains(chunkResp.status) else {
      let code = ObjectiveFilesContract.parseServerErrorCode(chunkResp.body)
      fileChanged = chunkResp.status == 409 || code == "shared_file_changed"
      errorMessage = strings.describeFileLoadError(code: code, httpStatus: chunkResp.status)
      return
    }
    let parsed = try ObjectiveFilesContract.parseSharedChunk(chunkResp.body)
    rawAccumulator = parsed.data
    setDecodedText(String(decoding: parsed.data, as: UTF8.self))
    nextOffset = parsed.next
    totalSize = parsed.size
    chunkVersion = parsed.version
  }

  private func loadMore() async {
    guard case .shared(let objectiveId, let entry) = fetchMode,
          let offset = nextOffset,
          !isLoadingMore,
          let transport, transport.isValid else {
      return
    }
    isLoadingMore = true
    errorMessage = nil
    fileChanged = false
    defer { isLoadingMore = false }

    do {
      let resp = try await transport.objectiveFileRead(
        .sharedChunk(objectiveId: objectiveId, relativePath: entry.path, offset: offset, version: chunkVersion)
      )
      guard !Task.isCancelled else { return }
      guard (200...299).contains(resp.status) else {
        let code = ObjectiveFilesContract.parseServerErrorCode(resp.body)
        fileChanged = resp.status == 409 || code == "shared_file_changed"
        errorMessage = strings.describeFileLoadError(code: code, httpStatus: resp.status)
        return
      }
      let parsed = try ObjectiveFilesContract.parseSharedChunk(resp.body)
      rawAccumulator.append(parsed.data)
      setDecodedText(String(decoding: rawAccumulator, as: UTF8.self))
      nextOffset = parsed.next
      totalSize = parsed.size
      chunkVersion = parsed.version
    } catch is CancellationError {
      return
    } catch let clientError as ConsoleClientError {
      errorMessage = strings.describeTransientError(ObjectiveStateTransport.mapClientError(clientError))
    } catch let loadError as ObjectiveLoadError {
      errorMessage = strings.describeTransientError(loadError)
    } catch {
      errorMessage = strings.describeFileLoadError(code: nil, httpStatus: nil)
    }
  }

  private func setDecodedText(_ decoded: String) {
    textContent = decoded
    plainTextChunks = Self.splitIntoRenderChunks(decoded)
  }

  /// Splits large plain text into bounded line chunks so each SwiftUI `Text` stays far below
  /// CoreAnimation's 16,384 px texture limit and renders lazily inside `LazyVStack`.
  private static func splitIntoRenderChunks(
    _ text: String,
    linesPerChunk: Int = 40,
    maxCharsPerChunk: Int = 6_000
  ) -> [String] {
    guard !text.isEmpty else { return [] }
    var chunks: [String] = []
    var current = ""
    var lineCount = 0

    func flush() {
      if lineCount > 0 {
        chunks.append(current)
        current = ""
        lineCount = 0
      }
    }

    var idx = text.startIndex
    while idx < text.endIndex {
      let nextNewline = text[idx...].firstIndex(of: "\n")
      let lineEnd = nextNewline ?? text.endIndex
      let line = text[idx..<lineEnd]

      if line.count > maxCharsPerChunk {
        flush()
        var segStart = line.startIndex
        while segStart < line.endIndex {
          let segEnd = line.index(segStart, offsetBy: maxCharsPerChunk, limitedBy: line.endIndex) ?? line.endIndex
          chunks.append(String(line[segStart..<segEnd]))
          segStart = segEnd
        }
      } else {
        if lineCount > 0 && (lineCount >= linesPerChunk || current.count + line.count + 1 > maxCharsPerChunk) {
          flush()
        }
        if lineCount > 0 {
          current.append("\n")
        }
        current.append(contentsOf: line)
        lineCount += 1
      }

      if let nl = nextNewline {
        idx = text.index(after: nl)
      } else {
        break
      }
    }
    flush()
    return chunks
  }

  private func fencedJSONBlock(_ text: String) -> String {
    var longest = 2
    var run = 0
    for ch in text {
      if ch == "`" {
        run += 1
        if run > longest { longest = run }
      } else {
        run = 0
      }
    }
    let fence = String(repeating: "`", count: longest + 1)
    return "\(fence)json\n\(text)\n\(fence)"
  }
}

// MARK: - Non-Previewable Shared File

private struct NonPreviewableSharedFileView: View {
  let title: String
  let subtitle: String
  let objectiveId: String
  let entry: SharedFolderEntry
  let transport: (any ObjectiveFileTransport)?
  let strings: ObjectiveStrings
  let onDismiss: () -> Void

  @State private var isDownloading = false
  @State private var errorMessage: String?
  @State private var shareFileURL: URL?

  var body: some View {
    NavigationStack {
      VStack(spacing: 14) {
        Image(systemName: "doc")
          .font(.system(size: 40))
          .foregroundStyle(FleetPalette.secondary)
        Text(strings.sharedNoPreview)
          .fleetText(.body, weight: .medium)
        if !subtitle.isEmpty {
          Text(subtitle)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }
        Text(strings.sharedNoPreviewDetail)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 12)

        Button {
          Task { await downloadAndShare() }
        } label: {
          Label(
            isDownloading ? strings.fileViewerDownloading : strings.fileViewerDownload,
            systemImage: "arrow.down.circle"
          )
        }
        .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: false))
        .disabled(isDownloading || transport == nil || transport?.isValid != true)
        .accessibilityIdentifier("objectiveSharedDownloadButton")

        if let errorMessage {
          Text(errorMessage)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.coral)
            .multilineTextAlignment(.center)
        }
      }
      .padding(24)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(MobileHomePalette.canvas)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(strings.fileViewerClose, action: onDismiss)
            .accessibilityIdentifier("objectiveFileViewerClose")
        }
      }
    }
    .sheet(item: Binding(
      get: { shareFileURL.map(ShareableFileURL.init(url:)) },
      set: { if $0 == nil { shareFileURL = nil } }
    )) { item in
      ObjectiveShareActivitySheet(url: item.url)
    }
  }

  private func downloadAndShare() async {
    guard let transport, transport.isValid else {
      errorMessage = strings.unauthorizedDescription
      return
    }
    guard entry.bytes <= ObjectiveFilesContract.maxFileBytes else {
      errorMessage = strings.fileViewerTooLarge
      return
    }
    isDownloading = true
    errorMessage = nil
    defer { isDownloading = false }

    do {
      let response = try await transport.objectiveFileRead(
        .sharedFile(objectiveId: objectiveId, relativePath: entry.path, download: true)
      )
      guard !Task.isCancelled else { return }
      guard (200...299).contains(response.status) else {
        let code = ObjectiveFilesContract.parseServerErrorCode(response.body)
        errorMessage = strings.describeFileLoadError(code: code, httpStatus: response.status)
        return
      }
      if let url = ObjectiveFileExportHelper.writeTempExportFile(fileName: entry.fileName, data: response.body) {
        shareFileURL = url
      } else {
        errorMessage = strings.fileViewerShareFailed
      }
    } catch is CancellationError {
      return
    } catch let clientError as ConsoleClientError {
      errorMessage = strings.describeTransientError(ObjectiveStateTransport.mapClientError(clientError))
    } catch {
      errorMessage = strings.describeFileLoadError(code: nil, httpStatus: nil)
    }
  }
}

// MARK: - Share Sheet Helper

struct ShareableFileURL: Identifiable {
  let id = UUID()
  let url: URL
}

enum ObjectiveFileExportHelper {
  static func writeTempExportFile(fileName: String, data: Data) -> URL? {
    guard let target = prepareExportURL(fileName: fileName) else { return nil }
    return (try? data.write(to: target, options: .atomic)) != nil ? target : nil
  }

  /// Where an export goes. Exports older than half an hour are cleared on the way.
  static func prepareExportURL(fileName: String) -> URL? {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("fleet-exports", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let cutoff = Date().addingTimeInterval(-1800)
      if let existing = try? FileManager.default.contentsOfDirectory(
        at: dir,
        includingPropertiesForKeys: [.contentModificationDateKey]
      ) {
        for url in existing {
          let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
          if modified < cutoff {
            try? FileManager.default.removeItem(at: url)
          }
        }
      }
      let safeName = ObjectiveFilesContract.sanitizeExportFileName(fileName)
      return dir.appendingPathComponent(safeName)
    } catch {
      return nil
    }
  }
}

struct ObjectiveShareActivitySheet: UIViewControllerRepresentable {
  let url: URL

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [url], applicationActivities: nil)
  }

  func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}
