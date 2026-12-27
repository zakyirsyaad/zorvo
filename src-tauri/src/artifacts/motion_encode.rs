//! Writes a motion render with AVFoundation: frames to H.264 in an MP4, then, when the motion has
//! audio, its tracks mixed to AAC and joined with the video. Everything here runs on the render's
//! own thread; nothing touches the main thread. Every object lives and dies on that thread.

use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_av_foundation::{
    AVAssetExportPresetAppleM4A, AVAssetExportPresetPassthrough, AVAssetExportSession,
    AVAssetExportSessionStatus, AVAssetTrack, AVAssetWriter, AVAssetWriterInput,
    AVAssetWriterInputPixelBufferAdaptor, AVAssetWriterStatus, AVAudioMixInputParameters,
    AVFileTypeAppleM4A, AVFileTypeMPEG4, AVMediaTypeAudio, AVMediaTypeVideo, AVMutableAudioMix,
    AVMutableAudioMixInputParameters, AVMutableComposition, AVURLAsset, AVVideoAverageBitRateKey,
    AVVideoCodecKey, AVVideoCodecTypeH264, AVVideoCompressionPropertiesKey,
    AVVideoExpectedSourceFrameRateKey, AVVideoHeightKey, AVVideoWidthKey,
};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{kCMPersistentTrackID_Invalid, kCMTimeZero, CMTime, CMTimeRange};
use objc2_core_video::{
    kCVPixelBufferHeightKey, kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey,
    kCVPixelFormatType_32BGRA, CVPixelBuffer, CVPixelBufferGetBaseAddress,
    CVPixelBufferGetBytesPerRow, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags,
    CVPixelBufferPool, CVPixelBufferUnlockBaseAddress,
};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};

use super::motion::{motion_file, AudioTrack, Motion};
use super::motion_pixels::rgba_to_bgra;

pub const ENCODE_FAILED: &str = "Zorvo could not write the video.";
/// About 0.12 bits per pixel per frame: 1080p at 60 fps is near 15 Mbit/s.
const BITS_PER_PIXEL_FRAME: f64 = 0.12;
/// How long one export step (the audio mix, the join) may take before it is given up.
const EXPORT_TIMEOUT: Duration = Duration::from_secs(600);
const AUDIO_TIMESCALE: i32 = 48_000;

fn failed() -> String {
    ENCODE_FAILED.to_string()
}

fn file_url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

/// A CoreFoundation string as the `NSString` it is toll-free bridged to.
fn bridged(key: &objc2_core_foundation::CFString) -> &NSString {
    // SAFETY: CFString and NSString are toll-free bridged: the same object under two names.
    unsafe { &*(key as *const objc2_core_foundation::CFString as *const NSString) }
}

fn dictionary(entries: &[(&NSString, &AnyObject)]) -> Retained<NSDictionary<NSString, AnyObject>> {
    let keys: Vec<&NSString> = entries.iter().map(|(key, _)| *key).collect();
    let values: Vec<&AnyObject> = entries.iter().map(|(_, value)| *value).collect();
    NSDictionary::from_slices(&keys, &values)
}

/// An H.264 MP4 being written, one frame at a time.
pub struct VideoWriter {
    /// Set once `finish` ran: a writer dropped before that is cancelled, never left writing.
    is_finished: bool,
    writer: Retained<AVAssetWriter>,
    input: Retained<AVAssetWriterInput>,
    adaptor: Retained<AVAssetWriterInputPixelBufferAdaptor>,
    width: u32,
    height: u32,
    fps: u32,
}

impl VideoWriter {
    /// Starts writing `path`, which must not exist yet.
    pub fn new(path: &Path, width: u32, height: u32, fps: u32) -> Result<Self, String> {
        let bit_rate = f64::from(width) * f64::from(height) * f64::from(fps) * BITS_PER_PIXEL_FRAME;
        // SAFETY: AVFoundation's writer, input and adaptor are made, configured and used on this
        // thread only. The dictionaries hold the documented keys with values of the documented
        // types (NSString codec, NSNumber sizes and rates, a nested NSDictionary).
        unsafe {
            let file_type = AVFileTypeMPEG4.ok_or_else(failed)?;
            let writer =
                AVAssetWriter::assetWriterWithURL_fileType_error(&file_url(path), file_type)
                    .map_err(|_| failed())?;
            writer.setShouldOptimizeForNetworkUse(true);
            let rate = NSNumber::new_f64(bit_rate.round());
            let frame_rate = NSNumber::new_u32(fps);
            let compression = dictionary(&[
                (AVVideoAverageBitRateKey.ok_or_else(failed)?, rate.as_ref()),
                (
                    AVVideoExpectedSourceFrameRateKey.ok_or_else(failed)?,
                    frame_rate.as_ref(),
                ),
            ]);
            let codec = AVVideoCodecTypeH264.ok_or_else(failed)?;
            let w = NSNumber::new_u32(width);
            let h = NSNumber::new_u32(height);
            let settings = dictionary(&[
                (AVVideoCodecKey.ok_or_else(failed)?, codec.as_ref()),
                (AVVideoWidthKey.ok_or_else(failed)?, w.as_ref()),
                (AVVideoHeightKey.ok_or_else(failed)?, h.as_ref()),
                (
                    AVVideoCompressionPropertiesKey.ok_or_else(failed)?,
                    compression.as_ref(),
                ),
            ]);
            let video = AVMediaTypeVideo.ok_or_else(failed)?;
            let input = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(
                video,
                Some(&settings),
            );
            input.setExpectsMediaDataInRealTime(false);
            let format = NSNumber::new_u32(kCVPixelFormatType_32BGRA);
            let attributes = dictionary(&[
                (bridged(kCVPixelBufferPixelFormatTypeKey), format.as_ref()),
                (bridged(kCVPixelBufferWidthKey), w.as_ref()),
                (bridged(kCVPixelBufferHeightKey), h.as_ref()),
            ]);
            let adaptor = AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(
                &input,
                Some(&attributes),
            );
            if !writer.canAddInput(&input) {
                return Err(failed());
            }
            writer.addInput(&input);
            if !writer.startWriting() {
                return Err(failed());
            }
            writer.startSessionAtSourceTime(kCMTimeZero);
            Ok(Self {
                is_finished: false,
                writer,
                input,
                adaptor,
                width,
                height,
                fps,
            })
        }
    }

    fn pixel_buffer(&self) -> Result<CFRetained<CVPixelBuffer>, String> {
        // SAFETY: the pool belongs to the adaptor and lives while it does; the out pointer is a
        // local that the pool fills with a +1 buffer, taken over by `CFRetained::from_raw`.
        unsafe {
            let pool: Retained<CVPixelBufferPool> =
                self.adaptor.pixelBufferPool().ok_or_else(failed)?;
            let mut raw: *mut CVPixelBuffer = std::ptr::null_mut();
            let status =
                CVPixelBufferPool::create_pixel_buffer(None, &pool, NonNull::from(&mut raw));
            if status != 0 {
                return Err(failed());
            }
            NonNull::new(raw)
                .map(|raw| CFRetained::from_raw(raw))
                .ok_or_else(failed)
        }
    }

    /// Appends frame `index`, an RGBA image of the writer's size.
    pub fn append(&self, index: u32, rgba: &[u8]) -> Result<(), String> {
        let row = self.width as usize * 4;
        if rgba.len() != row * self.height as usize {
            return Err(failed());
        }
        // SAFETY: as in `new`. The buffer is locked while its memory is written, each row within
        // `bytes_per_row`, and unlocked before it is appended.
        unsafe {
            while !self.input.isReadyForMoreMediaData() {
                if self.writer.status() == AVAssetWriterStatus::Failed {
                    return Err(failed());
                }
                std::thread::sleep(Duration::from_millis(2));
            }
            let buffer = self.pixel_buffer()?;
            if CVPixelBufferLockBaseAddress(&buffer, CVPixelBufferLockFlags(0)) != 0 {
                return Err(failed());
            }
            let base = CVPixelBufferGetBaseAddress(&buffer) as *mut u8;
            let stride = CVPixelBufferGetBytesPerRow(&buffer);
            if base.is_null() || stride < row {
                CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags(0));
                return Err(failed());
            }
            for (y, from) in rgba.chunks_exact(row).enumerate() {
                let to = std::slice::from_raw_parts_mut(base.add(y * stride), row);
                rgba_to_bgra(from, to);
            }
            CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags(0));
            let at = CMTime::new(i64::from(index), self.fps as i32);
            if !self
                .adaptor
                .appendPixelBuffer_withPresentationTime(&buffer, at)
            {
                return Err(failed());
            }
        }
        Ok(())
    }

    /// Ends the file and waits for it to be written.
    pub fn finish(mut self) -> Result<(), String> {
        self.is_finished = true;
        let (sent, received) = mpsc::channel();
        let done = RcBlock::new(move || {
            let _ = sent.send(());
        });
        // SAFETY: as in `new`; the block only sends on a channel, so it may run on any thread.
        unsafe {
            self.input.markAsFinished();
            self.writer.finishWritingWithCompletionHandler(&done);
        }
        received
            .recv_timeout(EXPORT_TIMEOUT)
            .map_err(|_| failed())?;
        // SAFETY: as in `new`.
        let status = unsafe { self.writer.status() };
        (status == AVAssetWriterStatus::Completed)
            .then_some(())
            .ok_or_else(failed)
    }
}

impl Drop for VideoWriter {
    fn drop(&mut self) {
        if self.is_finished {
            return;
        }
        // SAFETY: as in `new`; a writer still writing is cancelled before it is released.
        unsafe {
            if self.writer.status() == AVAssetWriterStatus::Writing {
                self.writer.cancelWriting();
            }
        }
    }
}

/// One audio track of a motion: its file, when it starts and its volume.
pub struct Track {
    pub file: PathBuf,
    pub start: f64,
    pub volume: f64,
}

fn seconds(value: f64) -> CMTime {
    // SAFETY: a plain value function.
    unsafe { CMTime::with_seconds(value, AUDIO_TIMESCALE) }
}

/// The first track of `kind` in the file at `path`, with its asset, which must stay alive as long
/// as the track is used: a track holds its asset weakly.
fn first_track(
    path: &Path,
    kind: &objc2_av_foundation::AVMediaType,
) -> Result<(Retained<AVURLAsset>, Retained<AVAssetTrack>), String> {
    let (sent, received) = mpsc::channel();
    // SAFETY: the asset is used on this thread; the block copies the first track out of the
    // array AVFoundation hands it (or nothing) and sends it, which is all it does.
    unsafe {
        let asset = AVURLAsset::URLAssetWithURL_options(&file_url(path), None);
        let done = RcBlock::new(
            move |tracks: *mut NSArray<AVAssetTrack>, _error: *mut objc2_foundation::NSError| {
                let first = tracks.as_ref().and_then(|tracks| tracks.firstObject());
                let _ = sent.send(first.map(SendTrack));
            },
        );
        asset.loadTracksWithMediaType_completionHandler(kind, &done);
        let track = received
            .recv_timeout(EXPORT_TIMEOUT)
            .map_err(|_| failed())?;
        track.map(|track| (asset, track.0)).ok_or_else(failed)
    }
}

/// A track handed from AVFoundation's queue back to the render thread, which then owns it.
struct SendTrack(Retained<AVAssetTrack>);
// SAFETY: the track is only moved across, never shared: the block's thread drops its handle.
unsafe impl Send for SendTrack {}

fn export(session: &AVAssetExportSession) -> Result<(), String> {
    let (sent, received) = mpsc::channel();
    let done = RcBlock::new(move || {
        let _ = sent.send(());
    });
    // SAFETY: the session is configured and started on this thread; the block only sends.
    unsafe {
        session.exportAsynchronouslyWithCompletionHandler(&done);
    }
    received
        .recv_timeout(EXPORT_TIMEOUT)
        .map_err(|_| failed())?;
    // SAFETY: as above.
    let status = unsafe { session.status() };
    (status == AVAssetExportSessionStatus::Completed)
        .then_some(())
        .ok_or_else(failed)
}

/// The audio tracks of `motion`, whose folder is `root`, each opened once: ready to mix, or why
/// it cannot be. A track is found as the preview finds it, so neither plays a file from outside
/// the folder.
pub fn audio_tracks(root: &Path, motion: &Motion) -> Vec<Result<Track, String>> {
    let open = |track: &AudioTrack| {
        let (file, _) = motion_file(root, &track.file)?;
        // SAFETY: a constant AVFoundation defines.
        first_track(&file, unsafe { AVMediaTypeAudio }?).ok()?;
        Some(Track {
            file,
            start: track.start,
            volume: track.volume,
        })
    };
    motion
        .audio
        .iter()
        .enumerate()
        .map(|(index, track)| {
            open(track).ok_or_else(|| {
                format!("audio[{index}].file: no sound Zorvo can read is there. Put the file in the motion's folder or remove the track.")
            })
        })
        .collect()
}

/// Mixes `tracks` (each placed at its start, at its volume, cut at `duration`) to an AAC file at
/// `out`, which must not exist.
pub fn mix_audio(tracks: &[Track], duration: f64, out: &Path) -> Result<(), String> {
    // SAFETY: every AVFoundation object is made and used on this thread; the composition is not
    // changed once its export starts. The media type is a constant AVFoundation defines.
    unsafe {
        let audio = AVMediaTypeAudio.ok_or_else(failed)?;
        let composition = AVMutableComposition::composition();
        let mut parameters: Vec<Retained<AVAudioMixInputParameters>> = Vec::new();
        // Each source and its asset are kept until the export has read them.
        let mut sources = Vec::new();
        for track in tracks {
            let (asset, source) = first_track(&track.file, audio)?;
            let length = (duration - track.start).max(0.0);
            let available = source.timeRange().duration;
            let wanted = seconds(length);
            let take = if CMTime::compare(available, wanted) < 0 {
                available
            } else {
                wanted
            };
            let target = composition
                .addMutableTrackWithMediaType_preferredTrackID(audio, kCMPersistentTrackID_Invalid)
                .ok_or_else(failed)?;
            target
                .insertTimeRange_ofTrack_atTime_error(
                    CMTimeRange::new(kCMTimeZero, take),
                    &source,
                    seconds(track.start),
                )
                .map_err(|_| failed())?;
            let input =
                AVMutableAudioMixInputParameters::audioMixInputParametersWithTrack(Some(&target));
            input.setVolume_atTime(track.volume as f32, kCMTimeZero);
            parameters.push(Retained::into_super(input));
            sources.push((asset, source));
        }
        let mix = AVMutableAudioMix::audioMix();
        mix.setInputParameters(&NSArray::from_retained_slice(&parameters));
        let session = AVAssetExportSession::exportSessionWithAsset_presetName(
            &composition,
            AVAssetExportPresetAppleM4A,
        )
        .ok_or_else(failed)?;
        session.setOutputURL(Some(&file_url(out)));
        session.setOutputFileType(Some(AVFileTypeAppleM4A.ok_or_else(failed)?));
        session.setAudioMix(Some(&mix));
        session.setTimeRange(CMTimeRange::new(kCMTimeZero, seconds(duration)));
        let exported = export(&session);
        drop(sources);
        exported
    }
}

/// Joins the video at `video` and the mixed audio at `audio` into an MP4 at `out`, without
/// encoding either again.
pub fn join(video: &Path, audio: &Path, duration: f64, out: &Path) -> Result<(), String> {
    // SAFETY: as in `mix_audio`.
    unsafe {
        let video_kind = AVMediaTypeVideo.ok_or_else(failed)?;
        let audio_kind = AVMediaTypeAudio.ok_or_else(failed)?;
        let (_video_asset, picture) = first_track(video, video_kind)?;
        let (_audio_asset, sound) = first_track(audio, audio_kind)?;
        let composition = AVMutableComposition::composition();
        let range = CMTimeRange::new(kCMTimeZero, picture.timeRange().duration);
        composition
            .addMutableTrackWithMediaType_preferredTrackID(video_kind, kCMPersistentTrackID_Invalid)
            .ok_or_else(failed)?
            .insertTimeRange_ofTrack_atTime_error(range, &picture, kCMTimeZero)
            .map_err(|_| failed())?;
        let sound_length = sound.timeRange().duration;
        let wanted = seconds(duration);
        let take = if CMTime::compare(sound_length, wanted) < 0 {
            sound_length
        } else {
            wanted
        };
        composition
            .addMutableTrackWithMediaType_preferredTrackID(audio_kind, kCMPersistentTrackID_Invalid)
            .ok_or_else(failed)?
            .insertTimeRange_ofTrack_atTime_error(
                CMTimeRange::new(kCMTimeZero, take),
                &sound,
                kCMTimeZero,
            )
            .map_err(|_| failed())?;
        let session = AVAssetExportSession::exportSessionWithAsset_presetName(
            &composition,
            AVAssetExportPresetPassthrough,
        )
        .ok_or_else(failed)?;
        session.setOutputURL(Some(&file_url(out)));
        session.setOutputFileType(Some(AVFileTypeMPEG4.ok_or_else(failed)?));
        session.setShouldOptimizeForNetworkUse(true);
        export(&session)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::motion::parse_motion;
    use crate::artifacts::test_support::Temp;

    /// A tenth of a second of silence as a 16-bit mono WAV.
    fn silence() -> Vec<u8> {
        const RATE: u32 = 8_000;
        const DATA_LEN: u32 = RATE / 10 * 2;
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + DATA_LEN).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&RATE.to_le_bytes());
        wav.extend_from_slice(&(RATE * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&DATA_LEN.to_le_bytes());
        wav.resize(wav.len() + DATA_LEN as usize, 0);
        wav
    }

    fn motion_with(files: &[&str]) -> Motion {
        let audio: Vec<_> = files
            .iter()
            .map(|file| serde_json::json!({ "file": file }))
            .collect();
        let spec = serde_json::json!({
            "version": 1, "title": "T", "duration": 2, "audio": audio,
            "formats": [{ "id": "wide", "width": 640, "height": 360 }],
        });
        parse_motion(spec.to_string().as_bytes()).expect("motion")
    }

    #[test]
    fn a_track_with_sound_can_be_mixed() {
        let folder = Temp::new("audio-good");
        std::fs::write(folder.0.join("bed.wav"), silence()).unwrap();

        let tracks: Vec<Track> = audio_tracks(&folder.0, &motion_with(&["bed.wav"]))
            .into_iter()
            .collect::<Result<_, _>>()
            .expect("tracks");

        let mixed = folder.0.join("mixed.m4a");
        mix_audio(&tracks, 2.0, &mixed).expect("mix");
        assert!(mixed.is_file());
    }

    #[test]
    fn a_track_that_is_missing_or_no_sound_is_refused_by_its_number() {
        let folder = Temp::new("audio-bad");
        std::fs::write(folder.0.join("bed.wav"), silence()).unwrap();
        std::fs::write(folder.0.join("notes.mp3"), "not a sound").unwrap();
        let motion = motion_with(&["gone.mp3", "bed.wav", "notes.mp3"]);

        let tracks = audio_tracks(&folder.0, &motion);

        assert_eq!(
            tracks[0].as_ref().err().map(String::as_str),
            Some("audio[0].file: no sound Zorvo can read is there. Put the file in the motion's folder or remove the track.")
        );
        assert!(tracks[1].is_ok());
        assert!(tracks[2]
            .as_ref()
            .is_err_and(|error| error.starts_with("audio[2].file: ")));
    }

    #[test]
    fn a_track_that_is_a_link_out_of_the_folder_is_refused() {
        let outside = Temp::new("audio-outside");
        std::fs::write(outside.0.join("bed.wav"), silence()).unwrap();
        let folder = Temp::new("audio-link");
        std::os::unix::fs::symlink(outside.0.join("bed.wav"), folder.0.join("bed.wav")).unwrap();

        assert!(audio_tracks(&folder.0, &motion_with(&["bed.wav"]))[0].is_err());
    }
}
