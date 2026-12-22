import SwiftUI

struct ConversationQuoteList: View {
  let quotes: [ConversationQuote]
  let strings: ConversationStrings
  let ink: Color

  var body: some View {
    ForEach(Array(quotes.enumerated()), id: \.offset) { _, quote in
      QuoteChip(quote: quote, ko: strings.language == .ko, compact: false)
        .foregroundStyle(ink)
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(ink.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
    }
  }
}

struct ConversationQuoteTray: View {
  let quotes: [ConversationQuote]
  let strings: ConversationStrings
  let save: (UUID, String, String) -> Void
  let remove: (UUID) -> Void
  @State private var editing: ConversationQuote?
  private var ko: Bool { strings.language == .ko }

  var body: some View {
    if !quotes.isEmpty {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(quotes) { quote in
            HStack(spacing: 0) {
              Button { editing = quote } label: {
                QuoteChip(quote: quote, ko: ko, compact: true)
                  .frame(maxWidth: 216, minHeight: 44, alignment: .leading)
                  .padding(.leading, 10).padding(.vertical, 4)
                  .contentShape(Rectangle())
              }
              .accessibilityHint(ko ? "인용 편집" : "Edit quote")
              Button { remove(quote.id) } label: {
                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).frame(width: 36, height: 44)
              }
              .accessibilityLabel(strings.removeQuoteLabel)
            }
            .buttonStyle(.plain)
            .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(FleetPalette.capsuleRim))
          }
        }
      }
      .accessibilityIdentifier("conversationQuoteTray")
      .sheet(item: $editing) { quote in
        QuoteEditor(quote: quote, ko: ko, save: save).presentationDetents([.medium, .large])
      }
    }
  }
}

private struct QuoteChip: View {
  let quote: ConversationQuote
  let ko: Bool
  let compact: Bool
  private var question: Bool { quote.kind == "question" }

  var body: some View {
    HStack(alignment: .top, spacing: 6) {
      Image(systemName: question ? "questionmark.circle.fill" : "pencil")
        .font(.subheadline.weight(.semibold))
        .padding(3)
        .background((question ? Color.blue : Color.orange).opacity(0.24),
                    in: RoundedRectangle(cornerRadius: 6))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        let kind = question ? (ko ? "질문" : "Question") : (ko ? "댓글" : "Comment")
        Text(verbatim: "\(kind) · \(quote.sourceLabel)")
          .fleetFont(.caption2, weight: .semibold).opacity(0.8).lineLimit(1)
        Text(verbatim: quote.excerpt).fleetFont(.caption1).lineLimit(compact ? 1 : 3)
        if let note = quote.note, !note.isEmpty {
          Text(verbatim: note).fleetFont(.caption1, weight: .semibold).lineLimit(compact ? 1 : nil)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }
}

private struct QuoteEditor: View {
  let quote: ConversationQuote
  let ko: Bool
  let save: (UUID, String, String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var kind: String
  @State private var note: String
  private let limit = ConversationQuoteCodec.maxNote

  init(quote: ConversationQuote, ko: Bool, save: @escaping (UUID, String, String) -> Void) {
    self.quote = quote
    self.ko = ko
    self.save = save
    _kind = State(initialValue: quote.kind)
    _note = State(initialValue: quote.note ?? "")
  }

  var body: some View {
    NavigationStack {
      Form {
        Section(quote.sourceLabel) { Text(verbatim: quote.excerpt).font(.subheadline) }
        Section {
          Picker(ko ? "종류" : "Kind", selection: $kind) {
            Text(ko ? "댓글" : "Comment").tag("comment")
            Text(ko ? "질문" : "Question").tag("question")
          }.pickerStyle(.segmented)
          TextField(ko ? "메모 (선택)" : "Note (optional)", text: $note, axis: .vertical)
            .lineLimit(1...5)
            .onChange(of: note) { _, value in
              if value.utf16.count > limit { note = ConversationQuoteCodec.prefix(value, limit: limit) }
            }
        } footer: {
          Text("\(note.utf16.count)/\(limit)").monospacedDigit()
        }
      }
      .navigationTitle(ko ? "인용 편집" : "Edit quote")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button(ko ? "취소" : "Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button(ko ? "저장" : "Save") {
            save(quote.id, kind, note)
            dismiss()
          }
        }
      }
    }
  }
}
