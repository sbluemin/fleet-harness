import SwiftUI

struct MobileHomePresence: View {
  @ObservedObject var tracker: PresenceDeviceListTracker
  let onClose: () -> Void
  @State private var showingDevices = false

  var body: some View {
    entry.onChange(of: tracker.supported) { _, supported in
      if !supported { showingDevices = false }
    }
  }

  @ViewBuilder private var entry: some View {
    if let list = tracker.current {
      let count = list.devices.count
      let label = FleetAppLanguage.isKorean ? "접속 기기 \(count)대"
        : (count == 1 ? "1 connected device" : "\(count) connected devices")
      MobileHomeChromeButton(
        action: { showingDevices = true },
        drawer: .init(identifier: "mobileHomeDrawerDevicesButton", label: label, onEscape: onClose)
      ) {
        HStack(spacing: 10) {
          Image(systemName: "laptopcomputer.and.iphone")
          Text(label)
            .fleetFont(.subheadline, weight: .medium)
            .lineLimit(1)
          Spacer(minLength: 0)
          Image(systemName: "chevron.right")
            .font(.caption.weight(.semibold))
            .foregroundStyle(FleetPalette.secondary)
        }
        .foregroundStyle(FleetPalette.text)
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(MobileHomeRowPressStyle())
      .padding(.horizontal, 18)
      .sheet(isPresented: $showingDevices) {
        PresenceDeviceSheet(tracker: tracker)
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
      }
    }
  }
}

private struct PresenceDeviceSheet: View {
  @ObservedObject var tracker: PresenceDeviceListTracker
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion

  var body: some View {
    let ko = FleetAppLanguage.isKorean
    let motion: Animation? = systemReduceMotion || appLightMotion ? nil : .easeInOut(duration: 0.16)
    NavigationStack {
      if let list = tracker.current {
        List(list.devices) { device in
          let online = device.state == .online
          HStack(spacing: 14) {
            Image(systemName: device.kind.symbol)
              .font(.title3)
              .frame(width: 28)
              .accessibilityLabel(device.kind.label)
            VStack(alignment: .leading, spacing: 4) {
              Text(verbatim: device.name)
                .fleetFont(.body, weight: .medium)
              HStack(spacing: 6) {
                Circle()
                  .fill(online ? FleetPalette.positive : Color.secondary)
                  .frame(width: 7, height: 7)
                  .accessibilityHidden(true)
                Text(online ? (ko ? "접속 중" : "Online") : (ko ? "자리 비움" : "Away"))
                  .contentTransition(.opacity)
              }
              .animation(motion, value: device.state)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.secondary)
            }
            if device.id == list.selfId {
              Spacer(minLength: 0)
              Text(ko ? "이 기기" : "This device")
                .fleetFont(.caption1, weight: .medium)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(MobileHomePalette.subtleFill, in: Capsule())
            }
          }
          .padding(.vertical, 4)
          .foregroundStyle(FleetPalette.text)
          .listRowBackground(FleetPalette.panel)
          .accessibilityElement(children: .combine)
        }
        .scrollContentBackground(.hidden)
        .background(FleetPalette.canvas)
        .tint(FleetPalette.text)
        .animation(motion, value: list.devices.map(\.id))
        .navigationTitle(ko ? "접속 기기" : "Connected devices")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button(ko ? "완료" : "Done") { dismiss() }
          }
        }
      }
    }
  }
}

private extension PresenceDevice.Kind {
  var symbol: String {
    switch self {
    case .desktop: "desktopcomputer"
    case .browser: "globe"
    case .ios: "iphone"
    case .android: "smartphone"
    }
  }

  var label: String {
    switch self {
    case .desktop: FleetAppLanguage.isKorean ? "데스크톱" : "Desktop"
    case .browser: FleetAppLanguage.isKorean ? "브라우저" : "Browser"
    case .ios: "iOS"
    case .android: "Android"
    }
  }
}
