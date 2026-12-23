import SwiftUI
import UIKit

/// Display model for the 6-second computer-use request banner.
/// Visibility and 6-second expiry decisions are owned by `AttentionFeed`; this view handles
/// periodic countdown ticks, enter/leave animation, opening the approval panel, and dismissal.
struct AttentionBannerPresentation: Equatable, Identifiable, Sendable {
  let id: String
  let title: String
  let expiresAt: Int64
  var isLeaving: Bool = false
  var objectiveId: String? = nil
  var objectiveExecutionMode: String? = nil

  init(
    id: String,
    title: String,
    expiresAt: Int64,
    isLeaving: Bool = false,
    objectiveId: String? = nil,
    objectiveExecutionMode: String? = nil
  ) {
    self.id = id
    self.title = title
    self.expiresAt = expiresAt
    self.isLeaving = isLeaving
    self.objectiveId = objectiveId
    self.objectiveExecutionMode = objectiveExecutionMode
  }

  init?(row: AttentionRow, isLeaving: Bool = false) {
    guard let expiresAt = row.expiresAt else { return nil }
    self.id = row.id
    self.title = row.title
    self.expiresAt = expiresAt
    self.isLeaving = isLeaving
    self.objectiveId = row.objectiveId
    self.objectiveExecutionMode = row.objectiveExecutionMode
  }
}

struct AttentionRequestBannerView: View {
  let banner: AttentionBannerPresentation?
  var strings: AttentionStrings = .current
  var nowMs: Int64? = nil
  var tickIntervalSeconds: TimeInterval = 1.0
  var onTick: ((Int64) -> Void)? = nil
  let onOpen: () -> Void
  let onDismiss: () -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    ZStack(alignment: .top) {
      if let banner {
        AttentionClockScope(active: nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
          bannerCard(banner: banner, nowMs: currentNowMs)
        }
        .opacity(banner.isLeaving ? 0 : 1)
        .offset(y: banner.isLeaving && !reduceMotion ? -14 : 0)
        .transition(
          reduceMotion
            ? .opacity
            : .asymmetric(
                insertion: .move(edge: .top).combined(with: .opacity),
                removal: .move(edge: .top).combined(with: .opacity)
              )
        )
        .task(id: banner.id) {
          announceArrivalIfNeeded()
          guard let onTick, tickIntervalSeconds > 0 else { return }
          let nanos = UInt64(max(0.1, tickIntervalSeconds) * 1_000_000_000)
          while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: nanos)
            if Task.isCancelled { break }
            onTick(Int64(Date().timeIntervalSince1970 * 1000))
          }
        }
      }
    }
    .animation(
      AttentionMotion.standardAnimation(
        reducedMotion: reduceMotion,
        duration: banner?.isLeaving == true ? AttentionMotion.bannerLeaveDuration : AttentionMotion.bannerEnterDuration
      ),
      value: banner
    )
  }

  private func bannerCard(banner: AttentionBannerPresentation, nowMs: Int64) -> some View {
    let remaining = AttentionStrings.secondsLeft(expiresAt: banner.expiresAt, nowMs: nowMs)
    let isLow = remaining <= 30
    let titleText = strings.bannerTitle(for: banner.title)
    let subtitleText = strings.bannerComputerSubtitle(secondsLeft: remaining)

    return Group {
      if dynamicTypeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 10) {
          bannerContent(
            titleText: titleText,
            subtitleText: subtitleText,
            isLow: isLow,
            objectiveMode: banner.objectiveExecutionMode,
            objectiveId: banner.objectiveId
          )
          HStack(spacing: 8) {
            openButton
            Spacer(minLength: 4)
            dismissButton
          }
        }
      } else {
        HStack(spacing: 12) {
          bannerContent(
            titleText: titleText,
            subtitleText: subtitleText,
            isLow: isLow,
            objectiveMode: banner.objectiveExecutionMode,
            objectiveId: banner.objectiveId
          )
          openButton
          dismissButton
        }
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .background(
      AttentionPalette.elevatedSurface,
      in: RoundedRectangle(cornerRadius: 18, style: .continuous)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(
          isLow ? AttentionPalette.urgentForeground.opacity(0.45) : AttentionPalette.strongHairline,
          lineWidth: 1
        )
    )
    .shadow(color: AttentionPalette.floatingShadow, radius: 14, x: 0, y: 6)
    .padding(.horizontal, 14)
    .padding(.top, 8)
    .accessibilityElement(children: .contain)
    .accessibilityAction(.escape, onDismiss)
    .accessibilityIdentifier("attentionRequestBanner")
  }

  private func bannerContent(
    titleText: String,
    subtitleText: String,
    isLow: Bool,
    objectiveMode: String?,
    objectiveId: String?
  ) -> some View {
    HStack(spacing: 10) {
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(isLow ? AttentionPalette.urgentBackground : AttentionPalette.awaitingBackground)
        .frame(width: 34, height: 34)
        .overlay {
          Image(systemName: "desktopcomputer")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground)
        }
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 2) {
        SwarmTitleView(
          titleText,
          mode: objectiveMode,
          referenceId: objectiveId,
          textStyle: .subheadline
        )
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(FleetPalette.text)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

        Text(subtitleText)
          .font(.caption.monospacedDigit().weight(.medium))
          .foregroundStyle(isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
    }
  }

  private var openButton: some View {
    Button(action: onOpen) {
      Text(strings.bannerOpen)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(AttentionPalette.primaryActionText)
        .padding(.horizontal, 14)
        .frame(minHeight: 36)
        .background(AttentionPalette.primaryActionFill, in: Capsule())
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityIdentifier("attentionBannerOpenButton")
  }

  private var dismissButton: some View {
    Button(action: onDismiss) {
      Image(systemName: "xmark")
        .font(.system(size: 12, weight: .bold))
        .foregroundStyle(FleetPalette.secondary)
        .frame(width: 36, height: 36)
        .background(AttentionPalette.subtleFill, in: Circle())
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityLabel(strings.bannerDismiss)
    .accessibilityIdentifier("attentionBannerDismissButton")
  }

  private func announceArrivalIfNeeded() {
    UIAccessibility.post(notification: .announcement, argument: strings.bannerAnnouncement)
  }
}
