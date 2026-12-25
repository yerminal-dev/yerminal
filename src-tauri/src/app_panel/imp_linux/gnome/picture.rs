use super::*;
use std::io::Cursor;

/// The answer of `Capture`: the PNG of the whole frame, the frame's size in desktop units, the
/// scale of the monitor yerminal's window is on, and whether that window is a Wayland one.
pub type Shot = (Vec<u8>, (i32, i32), f64, bool);

/// No window is larger; a wrong size must not ask for all the memory.
const LARGEST: i32 = 32_768;

/// The image in the pixels yerminal's own window is drawn in. That can be another size than the
/// program drew: with a fractional scale GTK draws at the next whole one and the desktop shrinks
/// it, and the window may span monitors of different scales.
pub fn frame((png, (width, height), scale, wayland): &Shot) -> Result<Frame, HostError> {
    let scale = if *wayland && scale.is_finite() {
        scale.ceil().clamp(1.0, 8.0) as i32
    } else {
        1
    };
    let size = |v: i32| Some(v.checked_mul(scale)?).filter(|v| (1..=LARGEST).contains(v));
    let failed = || HostError::Failed("the picture has no usable size".to_owned());
    let (width, height) = (
        size(*width).ok_or_else(failed)?,
        size(*height).ok_or_else(failed)?,
    );
    let (from, pixels) = decode(png).map_err(|e| HostError::Failed(e.to_string()))?;
    let to = (width as usize, height as usize);
    Ok(Frame {
        width,
        height,
        pixels: if from == to {
            pixels
        } else {
            resize(&pixels, from, to)
        },
    })
}

type Size = (usize, usize);

/// BGRA rows of a PNG.
fn decode(png: &[u8]) -> Result<(Size, Vec<u8>), Box<dyn std::error::Error>> {
    let mut decoder = png::Decoder::new(Cursor::new(png));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info()?;
    let mut bytes = vec![
        0;
        reader
            .output_buffer_size()
            .ok_or("the picture is too large")?
    ];
    let info = reader.next_frame(&mut bytes)?;
    bytes.truncate(info.buffer_size());
    let pixels = match info.color_type {
        png::ColorType::Rgba => {
            bytes.chunks_exact_mut(4).for_each(|p| p.swap(0, 2));
            bytes
        }
        png::ColorType::Rgb => bytes
            .chunks_exact(3)
            .flat_map(|p| [p[2], p[1], p[0], 255])
            .collect(),
        other => return Err(format!("unexpected colors: {other:?}").into()),
    };
    Ok(((info.width as usize, info.height as usize), pixels))
}

/// For every pixel of a row or column the two old ones it lies between and the weight of the second
/// in 1/256.
fn steps(from: usize, to: usize) -> Vec<(usize, usize, u32)> {
    (0..to)
        .map(|i| {
            let at = (i as f64 + 0.5) * from as f64 / to as f64 - 0.5;
            let at = at.clamp(0.0, (from - 1) as f64);
            let first = at as usize;
            let weight = ((at - first as f64) * 256.0) as u32;
            (first, (first + 1).min(from - 1), weight)
        })
        .collect()
}

/// Bilinear, which halves cleanly.
fn resize(pixels: &[u8], from: Size, to: Size) -> Vec<u8> {
    let (columns, rows) = (steps(from.0, to.0), steps(from.1, to.1));
    let mut out = Vec::with_capacity(to.0 * to.1 * 4);
    for (y0, y1, wy) in rows {
        for &(x0, x1, wx) in &columns {
            for channel in 0..4 {
                let old = |x: usize, y: usize| u32::from(pixels[(y * from.0 + x) * 4 + channel]);
                let row = |y| old(x0, y) * (256 - wx) + old(x1, y) * wx;
                let sum = row(y0) * (256 - wy) + row(y1) * wy;
                out.push(((sum + (1 << 15)) >> 16) as u8);
            }
        }
    }
    out
}
