/// Decodes text that arrives in pieces. A character split between two pieces waits for its remaining bytes.
#[derive(Default)]
pub struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(text) => {
                    out.push_str(text);
                    self.pending.clear();
                    return out;
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    out.push_str(std::str::from_utf8(&self.pending[..valid]).unwrap_or_default());
                    match error.error_len() {
                        // Not UTF-8 at all: replace it as a lossy decoder does and go on.
                        Some(length) => {
                            out.push(char::REPLACEMENT_CHARACTER);
                            self.pending.drain(..valid + length);
                        }
                        None => {
                            self.pending.drain(..valid);
                            return out;
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Utf8Stream;

    #[test]
    fn keeps_characters_split_between_chunks() {
        let text = "data: {\"text\":\"한글 🙂 abc\"}\n\n";
        for size in 1..6 {
            let mut stream = Utf8Stream::default();
            let decoded: String = text.as_bytes().chunks(size).map(|chunk| stream.push(chunk)).collect();
            assert_eq!(decoded, text, "chunks of {size}");
        }
        let mut stream = Utf8Stream::default();
        assert_eq!(stream.push(b"a\xffb\xed"), "a\u{fffd}b");
        assert_eq!(stream.push(b"\x95\x9c"), "한");
    }
}
