//! Animated WebP recorder codec. Ports runtime/fleet-desktop/src/record-webp.ts using CoreGraphics
//! for PNG decode/crop/scale and libwebp-sys for lossy VP8 frame encoding.

use std::ptr;

#[cfg(target_os = "macos")]
use std::{ffi::c_void, ptr::NonNull};

#[cfg(target_os = "macos")]
use objc2_core_foundation::{CFData, CGPoint, CGRect, CGSize, CFRetained};
#[cfg(target_os = "macos")]
use objc2_core_graphics::{
    CGColorRenderingIntent, CGColorSpace, CGContext, CGDataProvider, CGImage, CGInterpolationQuality,
};
use sha2::{Digest, Sha256};

pub const DESKTOP_RECORD_MAX_MS: u32 = 10_000;
pub const DESKTOP_RECORD_MAX_EDGE: u32 = 1280;
pub const DESKTOP_RECORD_MAX_BYTES: usize = 10 * 1024 * 1024;
pub const DESKTOP_RECORD_FRAME_MS: u64 = 60;
pub const DESKTOP_RECORD_CAPTURE_GAP_MS: u32 = 250;
pub const DESKTOP_RECORD_MAX_CAPTURE_GAPS: usize = 40;

const HEADER_BYTES: usize = 44;
const WEBP_QUALITY: f32 = 82.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct RecordRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub struct EncodedClip {
    pub bytes: Vec<u8>,
    pub frames: usize,
    pub width: u32,
    pub height: u32,
    pub duration_ms: u32,
    pub lead_trim_ms: u32,
}

pub struct WebpEncoder {
    max_bytes: usize,
    max_edge: u32,
    region: Option<RecordRegion>,
    original_size: Option<(u32, u32)>,
    canvas_size: (u32, u32),
    previous_pixels: Option<Vec<u32>>,
    last_digest: Option<[u8; 32]>,
    chunks: Vec<Vec<u8>>,
    total_bytes: usize,
    last_time_ms: u32,
    elapsed_ms: u32,
    lead_trim_ms: u32,
}

impl WebpEncoder {
    pub fn new(max_bytes: usize, max_edge: u32, region: Option<RecordRegion>) -> Result<Self, &'static str> {
        if max_edge < 1 {
            return Err("record_encode_failed");
        }
        if let Some(r) = region {
            if r.width < 1 || r.height < 1 || r.x > 65535 || r.y > 65535 || r.width > 65535 || r.height > 65535 {
                return Err("record_invalid_region");
            }
        }
        Ok(Self {
            max_bytes,
            max_edge,
            region,
            original_size: None,
            canvas_size: (0, 0),
            previous_pixels: None,
            last_digest: None,
            chunks: Vec::new(),
            total_bytes: HEADER_BYTES,
            last_time_ms: 0,
            elapsed_ms: 0,
            lead_trim_ms: 0,
        })
    }

    pub fn add_frame(&mut self, png_bytes: &[u8], at_ms: u32) -> Result<(), &'static str> {
        let digest: [u8; 32] = Sha256::digest(png_bytes).into();
        if self.last_digest == Some(digest) {
            return Ok(());
        }
        self.last_digest = Some(digest);

        let (orig_w, orig_h, out_w, out_h, pixels) = decode_and_scale_png(
            png_bytes,
            self.region,
            self.max_edge,
            self.original_size,
        )?;
        if self.original_size.is_none() {
            self.original_size = Some((orig_w, orig_h));
            self.canvas_size = (out_w, out_h);
        }

        let width = out_w as usize;
        let height = out_h as usize;
        let (x, y, right, bottom) = if let Some(prev) = &self.previous_pixels {
            let mut min_x = width;
            let mut min_y = height;
            let mut max_right = 0usize;
            let mut max_bottom = 0usize;
            for row in 0..height {
                let start = row * width;
                let mut left = 0usize;
                let mut end = width;
                while left < width && pixels[start + left] == prev[start + left] {
                    left += 1;
                }
                if left == width {
                    continue;
                }
                while pixels[start + end - 1] == prev[start + end - 1] {
                    end -= 1;
                }
                min_x = min_x.min(left & !1);
                min_y = min_y.min(row & !1);
                max_right = max_right.max(end);
                max_bottom = row + 1;
            }
            if max_right == 0 {
                return Ok(());
            }
            (min_x, min_y, max_right, max_bottom)
        } else {
            (0, 0, width, height)
        };

        let patch_w = right - x;
        let patch_h = bottom - y;
        let mut rgb = Vec::with_capacity(patch_w * patch_h * 3);
        for row in y..bottom {
            let row_start = row * width;
            for col in x..right {
                let px = pixels[row_start + col].to_ne_bytes();
                // Bitmap context is RGBX8888 in memory order [R, G, B, X].
                rgb.push(px[0]);
                rgb.push(px[1]);
                rgb.push(px[2]);
            }
        }
        self.previous_pixels = Some(pixels);

        let still_webp = encode_webp_rgb(&rgb, patch_w as u32, patch_h as u32)?;
        let payload = extract_vp8_chunk(&still_webp)?;
        let header = build_anmf_header(x as u32, y as u32, patch_w as u32, patch_h as u32, payload.len());

        let frame_bytes = header.len() + payload.len();
        if self.total_bytes + frame_bytes > self.max_bytes {
            return Err("record_too_large");
        }
        self.total_bytes += frame_bytes;

        if !self.chunks.is_empty() {
            let duration = self.end_previous(at_ms, false);
            self.elapsed_ms = self.elapsed_ms.saturating_add(duration);
            self.last_time_ms = at_ms;
        }

        self.chunks.push(header);
        self.chunks.push(payload.to_vec());
        Ok(())
    }

    pub fn finish(&mut self, at_ms: u32) -> Result<EncodedClip, &'static str> {
        if self.chunks.is_empty() {
            return Err("record_no_frames");
        }
        let tail = self.end_previous(at_ms, true);
        let duration_ms = self.elapsed_ms.saturating_add(tail).max(1);
        let (width, height) = self.canvas_size;
        let mut out = Vec::with_capacity(self.total_bytes);
        out.extend_from_slice(&animation_header(self.total_bytes, width, height));
        for chunk in &self.chunks {
            out.extend_from_slice(chunk);
        }
        Ok(EncodedClip {
            bytes: out,
            frames: self.chunks.len() / 2,
            width,
            height,
            duration_ms,
            lead_trim_ms: self.lead_trim_ms,
        })
    }

    fn end_previous(&mut self, at_ms: u32, is_final: bool) -> u32 {
        let hold = at_ms.saturating_sub(self.last_time_ms).max(1);
        let is_first_frame = self.chunks.len() == 2;
        let duration = if is_final || is_first_frame { hold.min(700) } else { hold };
        if !is_final && is_first_frame {
            self.lead_trim_ms = hold.saturating_sub(duration);
        }
        if let Some(header_index) = self.chunks.len().checked_sub(2) {
            write_u24_le(&mut self.chunks[header_index][20..23], duration);
        }
        duration
    }
}

fn write_u24_le(dst: &mut [u8], value: u32) {
    dst[0] = (value & 0xff) as u8;
    dst[1] = ((value >> 8) & 0xff) as u8;
    dst[2] = ((value >> 16) & 0xff) as u8;
}

fn animation_header(total_bytes: usize, width: u32, height: u32) -> [u8; HEADER_BYTES] {
    let mut header = [0u8; HEADER_BYTES];
    header[0..4].copy_from_slice(b"RIFF");
    header[4..8].copy_from_slice(&((total_bytes - 8) as u32).to_le_bytes());
    header[8..16].copy_from_slice(b"WEBPVP8X");
    header[16..20].copy_from_slice(&10u32.to_le_bytes());
    header[20] = 0x02; // animation flag
    write_u24_le(&mut header[24..27], width.saturating_sub(1));
    write_u24_le(&mut header[27..30], height.saturating_sub(1));
    header[30..34].copy_from_slice(b"ANIM");
    header[34..38].copy_from_slice(&6u32.to_le_bytes());
    header
}

fn build_anmf_header(x: u32, y: u32, width: u32, height: u32, payload_len: usize) -> Vec<u8> {
    let mut header = vec![0u8; 24];
    header[0..4].copy_from_slice(b"ANMF");
    header[4..8].copy_from_slice(&((16 + payload_len) as u32).to_le_bytes());
    write_u24_le(&mut header[8..11], x / 2);
    write_u24_le(&mut header[11..14], y / 2);
    write_u24_le(&mut header[14..17], width.saturating_sub(1));
    write_u24_le(&mut header[17..20], height.saturating_sub(1));
    header[23] = 0x02;
    header
}

fn extract_vp8_chunk(still: &[u8]) -> Result<&[u8], &'static str> {
    let mut pos = 12usize;
    while pos + 8 <= still.len() {
        let size = u32::from_le_bytes([still[pos + 4], still[pos + 5], still[pos + 6], still[pos + 7]]) as usize;
        let end = pos + 8 + size + (size % 2);
        if end > still.len() {
            break;
        }
        if &still[pos..pos + 4] == b"VP8 " {
            return Ok(&still[pos..end]);
        }
        pos = end;
    }
    Err("record_encode_failed")
}

fn encode_webp_rgb(rgb: &[u8], width: u32, height: u32) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 {
        return Err("record_encode_failed");
    }
    let mut out_ptr: *mut u8 = ptr::null_mut();
    let stride = (width as i32).checked_mul(3).ok_or("record_encode_failed")?;
    let size = unsafe {
        libwebp_sys::WebPEncodeRGB(
            rgb.as_ptr(),
            width as i32,
            height as i32,
            stride,
            WEBP_QUALITY,
            &mut out_ptr,
        )
    };
    if size == 0 || out_ptr.is_null() {
        return Err("record_encode_failed");
    }
    let bytes = unsafe { std::slice::from_raw_parts(out_ptr, size).to_vec() };
    unsafe { libwebp_sys::WebPFree(out_ptr.cast()) };
    Ok(bytes)
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: Option<&CGColorSpace>,
        bitmap_info: u32,
    ) -> Option<NonNull<CGContext>>;
}

#[cfg(target_os = "macos")]
fn decode_and_scale_png(
    png_bytes: &[u8],
    region: Option<RecordRegion>,
    max_edge: u32,
    expected_original: Option<(u32, u32)>,
) -> Result<(u32, u32, u32, u32, Vec<u32>), &'static str> {
    let cf_data = CFData::from_bytes(png_bytes);
    let provider = CGDataProvider::with_cf_data(Some(&cf_data)).ok_or("record_encode_failed")?;
    let image = unsafe {
        CGImage::with_png_data_provider(
            Some(&provider),
            ptr::null(),
            true,
            CGColorRenderingIntent::RenderingIntentDefault,
        )
    }
    .ok_or("record_encode_failed")?;

    let orig_w = CGImage::width(Some(&image)) as u32;
    let orig_h = CGImage::height(Some(&image)) as u32;
    if orig_w == 0 || orig_h == 0 {
        return Err("record_encode_failed");
    }
    if let Some((ew, eh)) = expected_original {
        if orig_w != ew || orig_h != eh {
            return Err("record_target_resized");
        }
    }

    let (src_w, src_h, source_image) = if let Some(r) = region {
        if r.x.saturating_add(r.width) > orig_w || r.y.saturating_add(r.height) > orig_h {
            return Err("record_invalid_region");
        }
        let crop_rect = CGRect::new(
            CGPoint::new(r.x as f64, r.y as f64),
            CGSize::new(r.width as f64, r.height as f64),
        );
        let cropped = CGImage::with_image_in_rect(Some(&image), crop_rect).ok_or("record_encode_failed")?;
        (r.width, r.height, cropped)
    } else {
        (orig_w, orig_h, image)
    };

    let scale = 1.0_f64.min(max_edge as f64 / src_w.max(src_h) as f64);
    let out_w = ((src_w as f64 * scale).round().max(1.0)) as u32;
    let out_h = ((src_h as f64 * scale).round().max(1.0)) as u32;

    let mut buffer = vec![0u32; (out_w as usize) * (out_h as usize)];
    // kCGImageAlphaNoneSkipLast (5) | kCGBitmapByteOrder32Big (4 << 12) => memory order [R, G, B, X].
    let bitmap_info: u32 = 5 | (4 << 12);
    let color_space = CGColorSpace::new_device_rgb().ok_or("record_encode_failed")?;
    let ctx_ptr = unsafe {
        CGBitmapContextCreate(
            buffer.as_mut_ptr().cast(),
            out_w as usize,
            out_h as usize,
            8,
            (out_w as usize) * 4,
            Some(&color_space),
            bitmap_info,
        )
    }
    .ok_or("record_encode_failed")?;
    let ctx: CFRetained<CGContext> = unsafe { CFRetained::from_raw(ctx_ptr) };
    CGContext::set_interpolation_quality(Some(&ctx), CGInterpolationQuality::High);
    let draw_rect = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(out_w as f64, out_h as f64));
    CGContext::draw_image(Some(&ctx), draw_rect, Some(&source_image));
    drop(ctx);

    Ok((orig_w, orig_h, out_w, out_h, buffer))
}

#[cfg(not(target_os = "macos"))]
fn decode_and_scale_png(
    png_bytes: &[u8],
    region: Option<RecordRegion>,
    max_edge: u32,
    expected_original: Option<(u32, u32)>,
) -> Result<(u32, u32, u32, u32, Vec<u32>), &'static str> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|_| "record_encode_failed")?;
    let mut raw = vec![0u8; reader.output_buffer_size().ok_or("record_encode_failed")?];
    let info = reader.next_frame(&mut raw).map_err(|_| "record_encode_failed")?;
    let orig_w = info.width;
    let orig_h = info.height;
    if orig_w == 0 || orig_h == 0 {
        return Err("record_encode_failed");
    }
    if let Some((ew, eh)) = expected_original {
        if orig_w != ew || orig_h != eh {
            return Err("record_target_resized");
        }
    }

    let bytes = &raw[..info.buffer_size()];
    let mut rgbx = vec![0u32; (orig_w as usize) * (orig_h as usize)];
    match info.color_type {
        png::ColorType::Rgb => {
            for (dst, px) in rgbx.iter_mut().zip(bytes.chunks_exact(3)) {
                *dst = u32::from_ne_bytes([px[0], px[1], px[2], 0xff]);
            }
        }
        png::ColorType::Rgba => {
            for (dst, px) in rgbx.iter_mut().zip(bytes.chunks_exact(4)) {
                *dst = u32::from_ne_bytes([px[0], px[1], px[2], 0xff]);
            }
        }
        png::ColorType::Grayscale => {
            for (dst, &g) in rgbx.iter_mut().zip(bytes.iter()) {
                *dst = u32::from_ne_bytes([g, g, g, 0xff]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for (dst, px) in rgbx.iter_mut().zip(bytes.chunks_exact(2)) {
                *dst = u32::from_ne_bytes([px[0], px[0], px[0], 0xff]);
            }
        }
        png::ColorType::Indexed => return Err("record_encode_failed"),
    }

    let (crop_x, crop_y, src_w, src_h) = if let Some(r) = region {
        if r.x.saturating_add(r.width) > orig_w || r.y.saturating_add(r.height) > orig_h {
            return Err("record_invalid_region");
        }
        (r.x as usize, r.y as usize, r.width, r.height)
    } else {
        (0, 0, orig_w, orig_h)
    };

    let scale = 1.0_f64.min(max_edge as f64 / src_w.max(src_h) as f64);
    let out_w = ((src_w as f64 * scale).round().max(1.0)) as u32;
    let out_h = ((src_h as f64 * scale).round().max(1.0)) as u32;

    if out_w == src_w && out_h == src_h && crop_x == 0 && crop_y == 0 && src_w == orig_w && src_h == orig_h {
        return Ok((orig_w, orig_h, out_w, out_h, rgbx));
    }

    let mut out = vec![0u32; (out_w as usize) * (out_h as usize)];
    let ow = orig_w as usize;
    let sw = src_w as f64;
    let sh = src_h as f64;
    let dw = out_w as f64;
    let dh = out_h as f64;

    for dy in 0..(out_h as usize) {
        let sy_f = ((dy as f64 + 0.5) * sh / dh - 0.5).clamp(0.0, (src_h - 1) as f64);
        let y0 = sy_f.floor() as usize;
        let y1 = (y0 + 1).min(src_h as usize - 1);
        let wy = sy_f - y0 as f64;
        let row0 = (crop_y + y0) * ow;
        let row1 = (crop_y + y1) * ow;
        for dx in 0..(out_w as usize) {
            let sx_f = ((dx as f64 + 0.5) * sw / dw - 0.5).clamp(0.0, (src_w - 1) as f64);
            let x0 = sx_f.floor() as usize;
            let x1 = (x0 + 1).min(src_w as usize - 1);
            let wx = sx_f - x0 as f64;

            let p00 = rgbx[row0 + crop_x + x0].to_ne_bytes();
            let p10 = rgbx[row0 + crop_x + x1].to_ne_bytes();
            let p01 = rgbx[row1 + crop_x + x0].to_ne_bytes();
            let p11 = rgbx[row1 + crop_x + x1].to_ne_bytes();

            let mut px = [0u8; 4];
            px[3] = 0xff;
            for c in 0..3 {
                let top = p00[c] as f64 * (1.0 - wx) + p10[c] as f64 * wx;
                let bot = p01[c] as f64 * (1.0 - wx) + p11[c] as f64 * wx;
                px[c] = (top * (1.0 - wy) + bot * wy).round().clamp(0.0, 255.0) as u8;
            }
            out[dy * (out_w as usize) + dx] = u32::from_ne_bytes(px);
        }
    }

    Ok((orig_w, orig_h, out_w, out_h, out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write;

    fn make_png(width: u32, height: u32, pixel_fn: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
        let mut raw = Vec::new();
        for y in 0..height {
            raw.push(0); // filter type None
            for x in 0..width {
                raw.extend_from_slice(&pixel_fn(x, y));
            }
        }
        let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
        z.write_all(&raw).unwrap();
        let compressed = z.finish().unwrap();

        let mut png = Vec::new();
        png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
            out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            out.extend_from_slice(kind);
            out.extend_from_slice(data);
            let mut crc: u32 = 0xffff_ffff;
            for &b in kind.iter().chain(data.iter()) {
                crc ^= b as u32;
                for _ in 0..8 {
                    crc = if (crc & 1) != 0 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
                }
            }
            out.extend_from_slice(&(!crc).to_be_bytes());
        }
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit RGB
        push_chunk(&mut png, b"IHDR", &ihdr);
        push_chunk(&mut png, b"IDAT", &compressed);
        push_chunk(&mut png, b"IEND", &[]);
        png
    }

    #[test]
    fn encodes_animated_webp_with_diff_patch_and_validates_bounds() {
        let f1 = make_png(32, 32, |_, _| [20, 40, 80]);
        let f2 = make_png(32, 32, |x, y| if x >= 8 && x < 16 && y >= 8 && y < 16 { [220, 60, 40] } else { [20, 40, 80] });
        let mut enc = WebpEncoder::new(DESKTOP_RECORD_MAX_BYTES, DESKTOP_RECORD_MAX_EDGE, None).unwrap();
        enc.add_frame(&f1, 0).unwrap();
        enc.add_frame(&f1, 100).unwrap(); // identical dedup
        enc.add_frame(&f2, 200).unwrap();
        let clip = enc.finish(350).unwrap();
        assert_eq!(&clip.bytes[0..4], b"RIFF");
        assert_eq!(&clip.bytes[8..16], b"WEBPVP8X");
        assert_eq!(&clip.bytes[30..34], b"ANIM");
        assert_eq!(&clip.bytes[44..48], b"ANMF");
        assert_eq!(clip.frames, 2);
        assert_eq!(clip.width, 32);
        assert_eq!(clip.height, 32);
        assert_eq!(clip.duration_ms, 350);

        let resized = make_png(40, 32, |_, _| [0, 0, 0]);
        assert_eq!(enc.add_frame(&resized, 400), Err("record_target_resized"));

        let mut bad_region = WebpEncoder::new(
            DESKTOP_RECORD_MAX_BYTES,
            DESKTOP_RECORD_MAX_EDGE,
            Some(RecordRegion { x: 20, y: 0, width: 20, height: 10 }),
        )
        .unwrap();
        assert_eq!(bad_region.add_frame(&f1, 0), Err("record_invalid_region"));
    }
}
