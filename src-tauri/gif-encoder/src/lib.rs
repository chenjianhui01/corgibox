//! Streaming screen GIF. Only the previous BGRA canvas and one pending indexed
//! rectangle survive a callback. Timestamps are active recording time, in ms.
use gif::{DisposalMethod, Encoder, Frame, Repeat};
use std::{
    fs::File,
    io::{BufWriter, Write},
    os::fd::FromRawFd,
};

type Result<T> = std::result::Result<T, gif::EncodingError>;

pub struct Recording {
    writer: Encoder<BufWriter<File>>,
    w: usize,
    h: usize,
    previous: Vec<u8>,
    scratch: Vec<u8>,
    pending: Option<Frame<'static>>,
    since: u64,
    bins: Vec<Bin>,
    keys: Vec<usize>,
    rows: Vec<(usize, usize)>,
    hint: Option<(usize, usize, usize, usize)>,
    last_palette: Vec<u8>,
    last_map: Vec<u8>,
    last_keys: Vec<usize>,
    emitted: u32,
    reused: u32,
}

#[derive(Default, Clone, Copy)]
struct Bin {
    count: u32,
    rgb: [u32; 3],
    index: u8,
}

fn key(p: &[u8]) -> usize {
    ((p[2] as usize >> 3) << 10) | ((p[1] as usize >> 3) << 5) | (p[0] as usize >> 3)
}

// Split the widest channel of occupied bins. A separate local table per
// changed rectangle leaves previously rendered text untouched.
fn palette(keys: &mut [usize], bins: &mut [Bin], budget: usize, out: &mut Vec<u8>) {
    if keys.len() <= budget {
        for &k in keys.iter() {
            let b = &mut bins[k];
            b.index = (out.len() / 3) as u8;
            out.extend(b.rgb.map(|v| (v / b.count) as u8));
        }
    } else if budget == 1 {
        let mut sum = [0u32; 3];
        let mut count = 0;
        for &k in keys.iter() {
            let b = &mut bins[k];
            b.index = (out.len() / 3) as u8;
            for (s, v) in sum.iter_mut().zip(b.rgb) {
                *s += v
            }
            count += b.count;
        }
        out.extend(sum.map(|v| (v / count) as u8));
    } else {
        let mut lo = [31; 3];
        let mut hi = [0; 3];
        for &k in keys.iter() {
            for i in 0..3 {
                let v = (k >> (5 * i)) & 31;
                lo[i] = lo[i].min(v);
                hi[i] = hi[i].max(v);
            }
        }
        let shift = 5 * (0..3).max_by_key(|&i| hi[i] - lo[i]).unwrap();
        let mid = keys.len() / 2;
        keys.select_nth_unstable_by_key(mid, |&k| ((k >> shift) & 31, k));
        let (a, b) = keys.split_at_mut(mid);
        palette(a, bins, budget / 2, out);
        palette(b, bins, budget - budget / 2, out);
    }
}
impl Recording {
    fn new(file: File, w: usize, h: usize) -> Result<Self> {
        let mut writer = Encoder::new(BufWriter::new(file), w as u16, h as u16, &[])?;
        writer.set_repeat(Repeat::Infinite)?;
        Ok(Self {
            writer,
            w,
            h,
            previous: Vec::new(),
            scratch: Vec::new(),
            pending: None,
            since: 0,
            bins: vec![Bin::default(); 32768],
            keys: Vec::new(),
            rows: vec![(0, w); h],
            hint: None,
            last_palette: Vec::new(),
            last_map: vec![0; 32768],
            last_keys: Vec::new(),
            emitted: 0,
            reused: 0,
        })
    }
    fn frame_palette(&mut self) -> Vec<u8> {
        // Stable mapping across consecutive UI frames, with exact means for
        // flat fills. Never silently reuse a palette after a colour changes.
        if self.keys.len() == self.last_keys.len()
            && self.keys.iter().all(|&k| {
                let i = self.last_map[k] as usize * 3;
                let bin = &self.bins[k];
                i != 0
                    && bin
                        .rgb
                        .iter()
                        .enumerate()
                        .all(|(ch, &v)| v / bin.count == u32::from(self.last_palette[i + ch]))
            })
        {
            for &k in &self.keys {
                self.bins[k].index = self.last_map[k]
            }
            self.reused += 1;
            return self.last_palette.clone();
        }
        let mut table = Vec::with_capacity(768);
        table.extend([0, 0, 0]);
        let mut colors = &mut self.keys[..];
        let mut budget = 255;
        if colors.len() > budget {
            // Reserve endpoints and the most frequent UI fills before partitioning.
            for extreme in [0, 32767] {
                if let Some(i) = colors.iter().position(|&k| k == extreme) {
                    colors.swap(0, i);
                    let (head, tail) = colors.split_at_mut(1);
                    palette(head, &mut self.bins, 1, &mut table);
                    colors = tail;
                    budget -= 1;
                }
            }
            let threshold = (colors.iter().map(|&k| self.bins[k].count).sum::<u32>() / 64).max(8);
            let mut n = 0;
            for i in 0..colors.len() {
                if self.bins[colors[i]].count >= threshold {
                    colors.swap(n, i);
                    n += 1;
                    if n == 8 {
                        break;
                    }
                }
            }
            let (head, tail) = colors.split_at_mut(n);
            palette(head, &mut self.bins, n, &mut table);
            colors = tail;
            budget -= n;
        }
        // At most 255 bins: palette() assigns directly without median splits.
        palette(colors, &mut self.bins, budget, &mut table);
        for k in self.last_keys.drain(..) {
            self.last_map[k] = 0
        }
        if self.keys.len() <= 255 {
            for &k in &self.keys {
                self.last_map[k] = self.bins[k].index
            }
            self.last_keys.extend_from_slice(&self.keys);
            self.last_palette.clone_from(&table);
        }
        table
    }
    fn flush_frame(&mut self, ms: u64) -> Result<()> {
        if let Some(mut frame) = self.pending.take() {
            let end = ((ms + 5) / 10).max(self.since + 2);
            frame.delay = (end - self.since).min(65535) as u16;
            self.writer.write_frame(&frame)?;
            self.scratch = frame.buffer.into_owned();
            self.since = end;
        }
        Ok(())
    }
    fn push(&mut self, pixels: &[u8], stride: usize, ms: u64) -> Result<()> {
        let first = self.previous.is_empty();
        let (mut l, mut t, mut r, mut b) = (0, 0, self.w, self.h);
        let hint = self.hint.take();
        if first {
            self.previous.resize(self.w * self.h * 4, 0);
        } else {
            (l, t, r, b) = (self.w, self.h, 0, 0);
            // Dirty rectangles can refer to an intervening dropped frame. Verify
            // the outside with bulk comparisons before trusting the hint.
            let (mut start, mut end) = (0, self.h);
            if let Some((_, top, _, bottom)) = hint {
                let line = self.w * 4;
                if line == stride
                    && pixels[..top * line] == self.previous[..top * line]
                    && pixels[bottom * line..self.h * line] == self.previous[bottom * line..]
                {
                    start = top;
                    end = bottom;
                }
            }
            for y in start..end {
                let row = &pixels[y * stride..y * stride + self.w * 4];
                let old = &self.previous[y * self.w * 4..(y + 1) * self.w * 4];
                let (mut left, mut right) = (0, self.w);
                if let Some((x, top, x2, bottom)) = hint {
                    if y >= top
                        && y < bottom
                        && row[..x * 4] == old[..x * 4]
                        && row[x2 * 4..] == old[x2 * 4..]
                    {
                        left = x;
                        right = x2;
                    }
                }
                if row[left * 4..right * 4] == old[left * 4..right * 4] {
                    self.rows[y] = (0, 0);
                    continue;
                }
                while left + 16 < right
                    && row[left * 4..left * 4 + 64] == old[left * 4..left * 4 + 64]
                {
                    left += 16
                }
                while right > left + 16
                    && row[right * 4 - 64..right * 4] == old[right * 4 - 64..right * 4]
                {
                    right -= 16
                }
                while left < right && row[left * 4..left * 4 + 4] == old[left * 4..left * 4 + 4] {
                    left += 1
                }
                while right > left && row[right * 4 - 4..right * 4] == old[right * 4 - 4..right * 4]
                {
                    right -= 1
                }
                self.rows[y] = (left, right);
                t = t.min(y);
                b = y + 1;
                l = l.min(left);
                r = r.max(right);
            }
            if b == 0 {
                return Ok(());
            }
            self.flush_frame(ms)?;
        }
        for k in self.keys.drain(..) {
            self.bins[k] = Bin::default()
        }
        let mut indices = std::mem::take(&mut self.scratch);
        indices.clear();
        indices.resize((r - l) * (b - t), 0);
        for y in t..b {
            let (left, right) = self.rows[y];
            if left == right {
                continue;
            }
            let row = &pixels[y * stride + left * 4..y * stride + right * 4];
            let old = &self.previous[(y * self.w + left) * 4..(y * self.w + right) * 4];
            for (i, (p, q)) in row.chunks_exact(4).zip(old.chunks_exact(4)).enumerate() {
                if !first && p == q {
                    continue;
                }
                indices[(y - t) * (r - l) + (left - l) + i] = 1;
                let k = key(p);
                let bin = &mut self.bins[k];
                if bin.count == 0 {
                    self.keys.push(k)
                }
                bin.count += 1;
                for (v, &c) in bin.rgb.iter_mut().zip(p[..3].iter().rev()) {
                    *v += u32::from(c)
                }
            }
        }
        let table = self.frame_palette();
        for y in t..b {
            let (left, right) = self.rows[y];
            if left == right {
                continue;
            }
            let row = &pixels[y * stride + left * 4..y * stride + right * 4];
            for (idx, p) in indices[(y - t) * (r - l) + (left - l)..]
                .iter_mut()
                .zip(row.chunks_exact(4))
            {
                if *idx != 0 {
                    *idx = self.bins[key(p)].index
                }
            }
            self.previous[(y * self.w + left) * 4..(y * self.w + right) * 4].copy_from_slice(row);
        }
        let mut frame = Frame::from_palette_pixels(
            (r - l) as u16,
            (b - t) as u16,
            indices,
            table,
            (!first).then_some(0),
        );
        frame.left = l as u16;
        frame.top = t as u16;
        frame.dispose = DisposalMethod::Keep;
        self.pending = Some(frame);
        self.emitted += 1;
        Ok(())
    }
    fn finish(mut self, ms: u64) -> Result<u64> {
        self.flush_frame(ms)?;
        self.writer.into_inner()?.flush()?;
        Ok(self.since * 10)
    }
}

/// # Safety
/// Takes ownership of an open, writable descriptor. Caller serializes all calls.
#[no_mangle]
pub unsafe extern "C" fn cb_gif_start(fd: i32, w: usize, h: usize) -> *mut Recording {
    if fd < 0 {
        return std::ptr::null_mut();
    }
    let f = File::from_raw_fd(fd);
    if !(1..=1280).contains(&w) || !(1..=1280).contains(&h) {
        return std::ptr::null_mut();
    }
    Recording::new(f, w, h)
        .map(|r| Box::into_raw(Box::new(r)))
        .unwrap_or_default()
}
/// # Safety
/// The encoder must be live and accessed on its serial worker only.
#[no_mangle]
pub unsafe extern "C" fn cb_gif_hint(
    handle: *mut Recording,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) {
    if let Some(r) = handle.as_mut() {
        r.hint = (left < right && top < bottom && right <= r.w && bottom <= r.h)
            .then_some((left, top, right, bottom))
    }
}
/// # Safety
/// Read on the encoder worker before closing the handle.
#[no_mangle]
pub unsafe extern "C" fn cb_gif_emitted(handle: *const Recording) -> u32 {
    handle.as_ref().map_or(0, |r| r.emitted)
}
/// # Safety
/// Handle is live and data points to at least height * stride bytes of locked BGRA.
#[no_mangle]
pub unsafe extern "C" fn cb_gif_frame(
    handle: *mut Recording,
    data: *const u8,
    stride: usize,
    ms: u64,
) -> bool {
    let Some(r) = handle.as_mut() else {
        return false;
    };
    if data.is_null() || stride < r.w * 4 || stride > 65536 || ms > 60000 {
        return false;
    }
    r.push(std::slice::from_raw_parts(data, r.h * stride), stride, ms)
        .is_ok()
}
/// Returns the actual duration in milliseconds, including the minimum frame
/// delay and GIF centisecond rounding. Zero means discarded or failed.
/// # Safety
/// Takes a live handle exactly once. No frame submission may race finalization.
#[no_mangle]
pub unsafe extern "C" fn cb_gif_close(handle: *mut Recording, ms: u64, save: bool) -> u64 {
    if handle.is_null() {
        return 0;
    }
    let r = Box::from_raw(handle);
    if !save || r.pending.is_none() || ms > 60000 {
        return 0;
    }
    r.finish(ms).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Seek, SeekFrom},
        time::Instant,
    };

    fn file(label: &str) -> File {
        let p = std::env::temp_dir().join(format!("cb-gif-{}-{label}", std::process::id()));
        let f = File::options()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&p)
            .unwrap();
        std::fs::remove_file(p).unwrap();
        f
    }
    #[test]
    fn padded_stride_timing_and_partial_changes() {
        let mut f = file("delta");
        let mut s = Recording::new(f.try_clone().unwrap(), 5, 3).unwrap();
        let mut p = [255u8; 72];
        s.push(&p, 24, 0).unwrap();
        p[22] = 0;
        s.push(&p, 24, 100).unwrap();
        p[28] = 0;
        p[36] = 0;
        s.push(&p, 24, 500).unwrap();
        p[28] = 255;
        s.push(&p, 24, 625).unwrap();
        s.finish(1000).unwrap();
        f.seek(SeekFrom::Start(0)).unwrap();
        let mut d = gif::DecodeOptions::new().read_info(f).unwrap();
        assert_eq!(d.read_next_frame().unwrap().unwrap().delay, 50);
        let f = d.read_next_frame().unwrap().unwrap();
        assert_eq!(
            (f.left, f.top, f.width, f.height, f.delay),
            (1, 1, 3, 1, 13)
        );
        assert_eq!(f.transparent, Some(f.buffer[1]));
        assert_eq!(f.dispose, DisposalMethod::Keep);
        let f = d.read_next_frame().unwrap().unwrap();
        assert_eq!((f.width, f.height, f.delay), (1, 1, 37));
        assert!(d.read_next_frame().unwrap().is_none());
    }
    #[test]
    fn full_palette_keeps_extremes_and_last_pixel() {
        let mut file = file("palette");
        let mut rec = Recording::new(file.try_clone().unwrap(), 32, 32).unwrap();
        let mut p = Vec::new();
        for n in 0..1024 {
            p.extend([(n % 32 * 8) as u8, (n / 32 * 8) as u8, 64, 255]);
        }
        p[0..3].fill(0);
        p[4092..4095].fill(255);
        rec.push(&p, 128, 0).unwrap();
        p[4092..4095].fill(0);
        rec.push(&p, 128, 200).unwrap();
        rec.push(&p, 128, 500).unwrap();
        rec.finish(30000).unwrap();
        file.rewind().unwrap();
        let mut opts = gif::DecodeOptions::new();
        opts.set_color_output(gif::ColorOutput::RGBA);
        let mut d = opts.read_info(file).unwrap();
        let f = d.read_next_frame().unwrap().unwrap();
        assert_eq!(&f.buffer[..4], &[0, 0, 0, 255]);
        assert_eq!(&f.buffer[4092..], &[255; 4]);
        let f = d.read_next_frame().unwrap().unwrap();
        assert_eq!(
            (f.left, f.top, f.width, f.height, f.delay),
            (31, 31, 1, 1, 2980)
        );
        assert!(d.read_next_frame().unwrap().is_none());
    }

    #[test]
    fn ffi_rejects_invalid_buffers_and_empty_recordings() {
        use std::os::fd::IntoRawFd;
        unsafe {
            assert!(cb_gif_start(file("invalid").into_raw_fd(), 1281, 1).is_null());
            let handle = cb_gif_start(file("empty").into_raw_fd(), 2, 1);
            assert!(!handle.is_null());
            assert!(!cb_gif_frame(handle, std::ptr::null(), 8, 0));
            assert!(!cb_gif_frame(handle, [0; 8].as_ptr(), 4, 0));
            assert_eq!(cb_gif_close(handle, 100, true), 0);
        }
    }

    #[test]
    fn close_reports_actual_duration_when_last_frame_arrives_at_stop() {
        use std::os::fd::IntoRawFd;
        let mut out = file("tail");
        let ms = unsafe {
            let handle = cb_gif_start(out.try_clone().unwrap().into_raw_fd(), 2, 1);
            assert!(cb_gif_frame(handle, [255; 8].as_ptr(), 8, 0));
            assert!(cb_gif_frame(handle, [0; 8].as_ptr(), 8, 399));
            cb_gif_close(handle, 399, true)
        };
        out.rewind().unwrap();
        let mut d = gif::DecodeOptions::new().read_info(out).unwrap();
        let mut total = 0;
        while let Some(frame) = d.read_next_frame().unwrap() {
            total += u64::from(frame.delay) * 10
        }
        assert_eq!(total, 420);
        assert_eq!(ms, total);
    }

    #[test]
    fn partial_hints_and_palette_cache_match_full_scans() {
        let mut a = file("hint");
        let mut b = file("full");
        let mut hinted = Recording::new(a.try_clone().unwrap(), 80, 40).unwrap();
        let mut full = Recording::new(b.try_clone().unwrap(), 80, 40).unwrap();
        let mut px = vec![255u8; 80 * 40 * 4];
        for i in 0..12 {
            let start = (i % 2) * 4 + 16 * 320;
            px[start..start + 4].copy_from_slice(&[0, 0, 0, 255]);
            if i > 0 {
                px[(1 - i % 2) * 4 + 16 * 320..(1 - i % 2) * 4 + 16 * 320 + 4].fill(255)
            }
            if i == 9 {
                px[3199 * 4] = 0
            }
            hinted.hint = Some((0, 12, 1, 20));
            hinted.push(&px, 320, i as u64 * 100).unwrap();
            full.push(&px, 320, i as u64 * 100).unwrap()
        }
        assert!(hinted.reused >= 6);
        hinted.finish(1200).unwrap();
        full.finish(1200).unwrap();
        use std::io::Read;
        a.rewind().unwrap();
        b.rewind().unwrap();
        let mut x = Vec::new();
        let mut y = Vec::new();
        a.read_to_end(&mut x).unwrap();
        b.read_to_end(&mut y).unwrap();
        assert_eq!(x, y);
    }
    #[test]
    #[ignore]
    fn benchmark_ui() {
        for motion in [false, true] {
            let f = file("bench");
            let mut s = Recording::new(f.try_clone().unwrap(), 1280, 720).unwrap();
            let mut p = vec![255; 1280 * 720 * 4];
            let start = Instant::now();
            for frame in 0..150 {
                let len = if motion { 1280 * 720 } else { 6400 };
                for (i, pixel) in p.chunks_exact_mut(4).take(len).enumerate() {
                    pixel[..3].copy_from_slice(&[
                        (i + frame) as u8,
                        (i / 1280) as u8,
                        (i / 256 + frame) as u8,
                    ]);
                }
                s.push(&p, 5120, frame as u64 * 100).unwrap();
            }
            let finish = Instant::now();
            s.finish(15000).unwrap();
            println!(
                "motion={motion} total={:?} finish={:?} size={}",
                start.elapsed(),
                finish.elapsed(),
                f.metadata().unwrap().len()
            );
        }
    }
}
