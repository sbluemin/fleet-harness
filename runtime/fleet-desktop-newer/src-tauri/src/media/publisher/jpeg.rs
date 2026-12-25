//! Native BGRA8888 -> JPEG encoding via macOS ImageIO + CoreGraphics or Windows WIC (`Graphics::Imaging`).
//!
//! Used for direct JPEG fallback when native `media::capture` is active and no renderer
//! WebCodecs/Canvas encoder is attached (e.g., capability wait timed out to JPEG-only).

#[cfg(target_os = "macos")]
pub fn encode_bgra_to_jpeg(
    bgra: &[u8],
    width: u32,
    height: u32,
    stride: u32,
    quality: u8,
) -> Option<Vec<u8>> {
    use std::ffi::{c_void, CString};
    use std::ptr;

    if width == 0 || height == 0 || stride < width.saturating_mul(4) {
        return None;
    }
    let min_bytes = (stride as usize).checked_mul(height as usize)?;
    if bgra.len() < min_bytes {
        return None;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        fn CFRelease(cf: *const c_void);
        fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> *mut c_void;
        fn CFDataGetLength(the_data: *const c_void) -> isize;
        fn CFDataGetBytePtr(the_data: *const c_void) -> *const u8;
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const i8,
            encoding: u32,
        ) -> *const c_void;
        fn CFNumberCreate(
            allocator: *const c_void,
            the_type: isize,
            value_ptr: *const c_void,
        ) -> *const c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
        fn CGColorSpaceRelease(space: *mut c_void);
        fn CGDataProviderCreateWithData(
            info: *mut c_void,
            data: *const c_void,
            size: usize,
            release_data: Option<extern "C" fn(*mut c_void, *const c_void, usize)>,
        ) -> *mut c_void;
        fn CGDataProviderRelease(provider: *mut c_void);
        fn CGImageCreate(
            width: usize,
            height: usize,
            bits_per_component: usize,
            bits_per_pixel: usize,
            bytes_per_row: usize,
            space: *mut c_void,
            bitmap_info: u32,
            provider: *mut c_void,
            decode: *const f64,
            should_interpolate: bool,
            intent: i32,
        ) -> *mut c_void;
        fn CGImageRelease(image: *mut c_void);
    }

    #[link(name = "ImageIO", kind = "framework")]
    extern "C" {
        static kCGImageDestinationLossyCompressionQuality: *const c_void;
        fn CGImageDestinationCreateWithData(
            data: *mut c_void,
            uti_type: *const c_void,
            count: usize,
            options: *const c_void,
        ) -> *mut c_void;
        fn CGImageDestinationAddImage(
            idst: *mut c_void,
            image: *mut c_void,
            properties: *const c_void,
        );
        fn CGImageDestinationFinalize(idst: *mut c_void) -> bool;
    }

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_CF_NUMBER_FLOAT64_TYPE: isize = 13;
    // kCGImageAlphaNoneSkipFirst (6) | kCGBitmapByteOrder32Little (2 << 12) = BGRA8888
    const BITMAP_INFO_BGRA: u32 = 6 | (2 << 12);

    let uti_cstr = CString::new("public.jpeg").ok()?;
    let q_f64: f64 = (quality.clamp(1, 100) as f64) / 100.0;

    unsafe {
        let color_space = CGColorSpaceCreateDeviceRGB();
        if color_space.is_null() {
            return None;
        }
        let provider = CGDataProviderCreateWithData(
            ptr::null_mut(),
            bgra.as_ptr().cast(),
            min_bytes,
            None,
        );
        if provider.is_null() {
            CGColorSpaceRelease(color_space);
            return None;
        }
        let image = CGImageCreate(
            width as usize,
            height as usize,
            8,
            32,
            stride as usize,
            color_space,
            BITMAP_INFO_BGRA,
            provider,
            ptr::null(),
            false,
            0,
        );
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(color_space);
        if image.is_null() {
            return None;
        }

        let mutable_data = CFDataCreateMutable(ptr::null(), 0);
        if mutable_data.is_null() {
            CGImageRelease(image);
            return None;
        }
        let uti = CFStringCreateWithCString(
            ptr::null(),
            uti_cstr.as_ptr(),
            K_CF_STRING_ENCODING_UTF8,
        );
        if uti.is_null() {
            CFRelease(mutable_data.cast());
            CGImageRelease(image);
            return None;
        }
        let dest = CGImageDestinationCreateWithData(mutable_data, uti, 1, ptr::null());
        CFRelease(uti);
        if dest.is_null() {
            CFRelease(mutable_data.cast());
            CGImageRelease(image);
            return None;
        }

        let q_num = CFNumberCreate(
            ptr::null(),
            K_CF_NUMBER_FLOAT64_TYPE,
            (&q_f64 as *const f64).cast(),
        );
        let props = if !q_num.is_null() {
            let keys = [kCGImageDestinationLossyCompressionQuality];
            let vals = [q_num];
            CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                vals.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            )
        } else {
            ptr::null()
        };

        CGImageDestinationAddImage(dest, image, props);
        let finalized = CGImageDestinationFinalize(dest);

        if !props.is_null() {
            CFRelease(props);
        }
        if !q_num.is_null() {
            CFRelease(q_num);
        }
        CFRelease(dest.cast());
        CGImageRelease(image);

        let result = if finalized {
            let len = CFDataGetLength(mutable_data.cast());
            let ptr = CFDataGetBytePtr(mutable_data.cast());
            if len >= 3 && !ptr.is_null() {
                Some(std::slice::from_raw_parts(ptr, len as usize).to_vec())
            } else {
                None
            }
        } else {
            None
        };
        CFRelease(mutable_data.cast());
        result
    }
}

#[cfg(windows)]
pub fn encode_bgra_to_jpeg(
    bgra: &[u8],
    width: u32,
    height: u32,
    stride: u32,
    quality: u8,
) -> Option<Vec<u8>> {
    use std::borrow::Cow;
    use windows::{
        core::HSTRING,
        Foundation::{PropertyType, PropertyValue},
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapEncoder, BitmapPixelFormat, BitmapPropertySet, BitmapTypedValue,
        },
        Storage::Streams::{DataReader, InMemoryRandomAccessStream},
        Win32::{
            Foundation::RPC_E_CHANGED_MODE,
            System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        },
    };

    const MAX_ENCODED_JPEG_BYTES: u64 = 32 * 1024 * 1024;

    if width == 0 || height == 0 {
        return None;
    }
    let min_stride = width.checked_mul(4)?;
    if stride < min_stride {
        return None;
    }
    let min_bytes = (stride as usize).checked_mul(height as usize)?;
    if bgra.len() < min_bytes {
        return None;
    }

    // Tightly pack rows when DXGI / capture stride exceeds width * 4.
    let packed: Cow<'_, [u8]> = if stride == min_stride {
        Cow::Borrowed(&bgra[..min_bytes])
    } else {
        let row_bytes = min_stride as usize;
        let total = row_bytes.checked_mul(height as usize)?;
        let mut buf = Vec::with_capacity(total);
        for y in 0..(height as usize) {
            let start = y * (stride as usize);
            buf.extend_from_slice(&bgra[start..start + row_bytes]);
        }
        Cow::Owned(buf)
    };

    struct RoGuard(bool);
    impl Drop for RoGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe {
                    RoUninitialize();
                }
            }
        }
    }

    let _ro_guard = match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
        Ok(()) => RoGuard(true),
        Err(err) if err.code() == RPC_E_CHANGED_MODE => RoGuard(false),
        Err(_) => return None,
    };

    let stream = InMemoryRandomAccessStream::new().ok()?;
    let props = BitmapPropertySet::new().ok()?;
    let q_f32: f32 = (quality.clamp(1, 100) as f32) / 100.0;
    let q_val = PropertyValue::CreateSingle(q_f32).ok()?;
    let q_typed = BitmapTypedValue::Create(&q_val, PropertyType::Single).ok()?;
    props.Insert(&HSTRING::from("ImageQuality"), &q_typed).ok()?;

    let encoder_id = BitmapEncoder::JpegEncoderId().ok()?;
    let encoder = BitmapEncoder::CreateWithEncodingOptionsAsync(encoder_id, &stream, &props)
        .ok()?
        .join()
        .ok()?;
    encoder
        .SetPixelData(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Ignore,
            width,
            height,
            96.0,
            96.0,
            &packed,
        )
        .ok()?;
    encoder.FlushAsync().ok()?.join().ok()?;

    let size = stream.Size().ok()?;
    if !(3..=MAX_ENCODED_JPEG_BYTES).contains(&size) {
        return None;
    }
    let size_u32 = u32::try_from(size).ok()?;
    let input = stream.GetInputStreamAt(0).ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    let loaded = reader.LoadAsync(size_u32).ok()?.join().ok()?;
    if loaded < 3 {
        return None;
    }
    let mut out = vec![0u8; loaded as usize];
    reader.ReadBytes(&mut out).ok()?;
    if out.len() >= 3 && out[0] == 0xFF && out[1] == 0xD8 && out[2] == 0xFF {
        Some(out)
    } else {
        None
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn encode_bgra_to_jpeg(
    _bgra: &[u8],
    _width: u32,
    _height: u32,
    _stride: u32,
    _quality: u8,
) -> Option<Vec<u8>> {
    None
}

#[cfg(all(test, any(target_os = "macos", windows)))]
mod tests {
    use super::*;
    use crate::media::publisher::wire::{is_valid_jpeg_prefix, parse_jpeg_dimensions};

    #[test]
    fn encodes_black_bgra_frame_to_valid_jpeg() {
        let width = 320u32;
        let height = 180u32;
        let stride = width * 4;
        let mut bgra = vec![0u8; (stride * height) as usize];
        for px in bgra.chunks_exact_mut(4) {
            px[3] = 255;
        }
        let jpeg = encode_bgra_to_jpeg(&bgra, width, height, stride, 72).expect("encode jpeg");
        assert!(is_valid_jpeg_prefix(&jpeg));
        assert_eq!(parse_jpeg_dimensions(&jpeg), Some((320, 180)));
    }
}
