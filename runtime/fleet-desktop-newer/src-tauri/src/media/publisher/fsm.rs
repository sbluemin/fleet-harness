//! Pure deterministic publisher target state machine.
//!
//! Direct port of `transitionRemoteStreamPublisher` from
//! `runtime/fleet-protocol/foundation/remote-stream/fallback.ts`.

use super::wire::{
    Capabilities, Channel, EndReason, FallbackReason, KeyframeReason, MediaMode, Quality,
    StreamStateNotice, TargetDemandMessage, TargetStatus, VideoCodec,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PublisherStatus {
    Idle,
    Live,
    Fallback,
    Ended,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublisherTargetState {
    pub channel: Channel,
    pub target_id: String,
    pub capabilities: Capabilities,
    pub status: PublisherStatus,
    pub mode: MediaMode,
    pub quality: Quality,
    pub stream_epoch: u64,
    pub viewer_count: u32,
    pub demand_mode: MediaMode,
    pub demand_fallback_reason: Option<FallbackReason>,
    pub capture_available: bool,
    pub capture_unavailable_reason: Option<FallbackReason>,
    pub encoder_failed_codecs: Vec<VideoCodec>,
    /// Locks JPEG fallback for the remainder of the current active demand (prevents oscillation).
    pub fallback_locked_for_demand: bool,
    pub fallback_reason: Option<FallbackReason>,
    pub last_keyframe_request_seq: u64,
    pub pending_keyframe: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)]
pub enum PublisherEvent {
    Demand(TargetDemandMessage),
    RequestKeyframe(KeyframeReason),
    CaptureUnavailable(FallbackReason),
    CaptureAvailable,
    EncoderFailed {
        codec: VideoCodec,
        reason: FallbackReason,
    },
    KeyframeEmitted,
    TargetEnded(EndReason),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PublisherAction {
    StartVideo {
        codec: VideoCodec,
        quality: Quality,
        stream_epoch: u64,
    },
    StartJpeg {
        quality: Quality,
        stream_epoch: u64,
        reason: FallbackReason,
    },
    ReconfigureQuality {
        mode: MediaMode,
        quality: Quality,
        stream_epoch: u64,
    },
    EmitKeyframe {
        stream_epoch: u64,
    },
    StopCapture,
    SendStreamState(StreamStateNotice),
}

pub fn create_publisher_state(
    channel: Channel,
    target_id: String,
    capabilities: Capabilities,
    quality: Quality,
) -> PublisherTargetState {
    let initial_mode = capabilities
        .codecs
        .first()
        .copied()
        .map(MediaMode::from_codec)
        .unwrap_or(MediaMode::Jpeg);
    PublisherTargetState {
        channel,
        target_id,
        capabilities,
        status: PublisherStatus::Idle,
        mode: initial_mode,
        quality,
        stream_epoch: 0,
        viewer_count: 0,
        demand_mode: initial_mode,
        demand_fallback_reason: None,
        capture_available: true,
        capture_unavailable_reason: None,
        encoder_failed_codecs: Vec::new(),
        fallback_locked_for_demand: false,
        fallback_reason: None,
        last_keyframe_request_seq: 0,
        pending_keyframe: false,
    }
}

fn resolve_desired_mode(state: &PublisherTargetState) -> (MediaMode, Option<FallbackReason>) {
    if state.fallback_locked_for_demand {
        return (
            MediaMode::Jpeg,
            Some(state.fallback_reason.unwrap_or(FallbackReason::ViewerFallback)),
        );
    }
    if !state.capture_available {
        return (
            MediaMode::Jpeg,
            Some(
                state
                    .capture_unavailable_reason
                    .unwrap_or(FallbackReason::CaptureUnavailable),
            ),
        );
    }
    if state.capabilities.codecs.is_empty() {
        return (MediaMode::Jpeg, Some(FallbackReason::WebcodecsUnsupported));
    }
    let Some(codec) = state.demand_mode.as_video_codec() else {
        return (
            MediaMode::Jpeg,
            Some(
                state
                    .demand_fallback_reason
                    .unwrap_or(FallbackReason::ViewerFallback),
            ),
        );
    };
    if !state.capabilities.codecs.contains(&codec) {
        return (MediaMode::Jpeg, Some(FallbackReason::CodecUnsupported));
    }
    if state.encoder_failed_codecs.contains(&codec) {
        return (
            MediaMode::Jpeg,
            Some(state.fallback_reason.unwrap_or(FallbackReason::EncoderError)),
        );
    }
    (MediaMode::from_codec(codec), None)
}

fn apply_active_mode(
    prev: &PublisherTargetState,
    mut candidate: PublisherTargetState,
    keyframe_requested: bool,
) -> (PublisherTargetState, Vec<PublisherAction>) {
    let mut actions = Vec::new();
    if candidate.viewer_count == 0 {
        if matches!(prev.status, PublisherStatus::Live | PublisherStatus::Fallback) {
            actions.push(PublisherAction::StopCapture);
        }
        candidate.status = PublisherStatus::Idle;
        candidate.viewer_count = 0;
        candidate.fallback_locked_for_demand = false;
        candidate.fallback_reason = None;
        candidate.pending_keyframe = false;
        return (candidate, actions);
    }

    let (desired_mode, desired_reason) = resolve_desired_mode(&candidate);
    let desired_status = if desired_mode == MediaMode::Jpeg {
        PublisherStatus::Fallback
    } else {
        PublisherStatus::Live
    };
    let was_inactive = matches!(prev.status, PublisherStatus::Idle | PublisherStatus::Ended);
    let mode_changed = desired_mode != prev.mode || desired_status != prev.status;
    let quality_changed = candidate.quality != prev.quality;

    if was_inactive || mode_changed {
        let next_epoch = candidate.stream_epoch + 1;
        if desired_mode == MediaMode::Jpeg {
            let reason = desired_reason.unwrap_or(FallbackReason::ViewerFallback);
            actions.push(PublisherAction::StartJpeg {
                quality: candidate.quality,
                stream_epoch: next_epoch,
                reason,
            });
            actions.push(PublisherAction::SendStreamState(StreamStateNotice {
                channel: candidate.channel,
                target_id: candidate.target_id.clone(),
                stream_epoch: next_epoch,
                mode: MediaMode::Jpeg,
                status: TargetStatus::Fallback,
                reason: Some(reason.as_str().into()),
            }));
            candidate.status = PublisherStatus::Fallback;
            candidate.mode = MediaMode::Jpeg;
            candidate.stream_epoch = next_epoch;
            candidate.fallback_locked_for_demand = true;
            candidate.fallback_reason = Some(reason);
            candidate.pending_keyframe = false;
            return (candidate, actions);
        }

        let codec = desired_mode.as_video_codec().expect("video mode has codec");
        actions.push(PublisherAction::StartVideo {
            codec,
            quality: candidate.quality,
            stream_epoch: next_epoch,
        });
        actions.push(PublisherAction::SendStreamState(StreamStateNotice {
            channel: candidate.channel,
            target_id: candidate.target_id.clone(),
            stream_epoch: next_epoch,
            mode: desired_mode,
            status: TargetStatus::Live,
            reason: None,
        }));
        candidate.status = PublisherStatus::Live;
        candidate.mode = desired_mode;
        candidate.stream_epoch = next_epoch;
        candidate.fallback_locked_for_demand = false;
        candidate.fallback_reason = None;
        candidate.pending_keyframe = true;
        return (candidate, actions);
    }

    if quality_changed {
        actions.push(PublisherAction::ReconfigureQuality {
            mode: desired_mode,
            quality: candidate.quality,
            stream_epoch: candidate.stream_epoch,
        });
    }

    if desired_mode != MediaMode::Jpeg && (keyframe_requested || quality_changed) {
        actions.push(PublisherAction::EmitKeyframe {
            stream_epoch: candidate.stream_epoch,
        });
        candidate.pending_keyframe = true;
    }

    (candidate, actions)
}

pub fn transition_publisher(
    state: &PublisherTargetState,
    event: PublisherEvent,
) -> (PublisherTargetState, Vec<PublisherAction>) {
    if state.status == PublisherStatus::Ended {
        return (state.clone(), Vec::new());
    }

    match event {
        PublisherEvent::Demand(msg) => {
            if msg.channel != state.channel || msg.target_id != state.target_id {
                return (state.clone(), Vec::new());
            }
            let keyframe_requested = msg.keyframe_request_seq > state.last_keyframe_request_seq;
            let mut candidate = state.clone();
            candidate.viewer_count = msg.viewer_count;
            candidate.demand_mode = msg.mode;
            candidate.demand_fallback_reason = msg.fallback_reason;
            candidate.quality = msg.quality;
            candidate.last_keyframe_request_seq =
                state.last_keyframe_request_seq.max(msg.keyframe_request_seq);
            apply_active_mode(state, candidate, keyframe_requested)
        }
        PublisherEvent::RequestKeyframe(_reason) => {
            if state.status != PublisherStatus::Live || state.mode == MediaMode::Jpeg {
                return (state.clone(), Vec::new());
            }
            let mut next = state.clone();
            next.pending_keyframe = true;
            (
                next,
                vec![PublisherAction::EmitKeyframe {
                    stream_epoch: state.stream_epoch,
                }],
            )
        }
        PublisherEvent::CaptureUnavailable(reason) => {
            let mut candidate = state.clone();
            candidate.capture_available = false;
            candidate.capture_unavailable_reason = Some(reason);
            candidate.fallback_reason = Some(reason);
            apply_active_mode(state, candidate, false)
        }
        PublisherEvent::CaptureAvailable => {
            let mut candidate = state.clone();
            candidate.capture_available = true;
            candidate.capture_unavailable_reason = None;
            apply_active_mode(state, candidate, false)
        }
        PublisherEvent::EncoderFailed { codec, reason } => {
            let mut candidate = state.clone();
            if !candidate.encoder_failed_codecs.contains(&codec) {
                candidate.encoder_failed_codecs.push(codec);
            }
            candidate.fallback_reason = Some(reason);
            apply_active_mode(state, candidate, false)
        }
        PublisherEvent::KeyframeEmitted => {
            if !state.pending_keyframe {
                return (state.clone(), Vec::new());
            }
            let mut next = state.clone();
            next.pending_keyframe = false;
            (next, Vec::new())
        }
        PublisherEvent::TargetEnded(reason) => {
            let mut actions = Vec::new();
            if matches!(
                state.status,
                PublisherStatus::Live | PublisherStatus::Fallback
            ) {
                actions.push(PublisherAction::StopCapture);
            }
            actions.push(PublisherAction::SendStreamState(StreamStateNotice {
                channel: state.channel,
                target_id: state.target_id.clone(),
                stream_epoch: state.stream_epoch,
                mode: state.mode,
                status: TargetStatus::Ended,
                reason: Some(reason.as_str().into()),
            }));
            let mut next = state.clone();
            next.status = PublisherStatus::Ended;
            next.viewer_count = 0;
            next.fallback_locked_for_demand = false;
            next.pending_keyframe = false;
            (next, actions)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demand(viewer_count: u32, mode: MediaMode, quality: Quality, kf_seq: u64) -> TargetDemandMessage {
        TargetDemandMessage {
            channel: Channel::ComputerUse,
            target_id: "win-1".into(),
            viewer_count,
            mode,
            quality,
            keyframe_request_seq: kf_seq,
            fallback_reason: None,
        }
    }

    #[test]
    fn video_to_fallback_lock_and_unlock_on_zero_viewers() {
        let caps = Capabilities {
            codecs: vec![VideoCodec::H264, VideoCodec::Vp9],
            jpeg: true,
            max_width: None,
            max_height: None,
        };
        let s0 = create_publisher_state(Channel::ComputerUse, "win-1".into(), caps, Quality::Balanced);

        // Start live video
        let (s1, a1) = transition_publisher(&s0, PublisherEvent::Demand(demand(1, MediaMode::H264, Quality::Balanced, 1)));
        assert_eq!(s1.status, PublisherStatus::Live);
        assert_eq!(s1.stream_epoch, 1);
        assert!(matches!(a1[0], PublisherAction::StartVideo { codec: VideoCodec::H264, stream_epoch: 1, .. }));

        // Capture unavailable locks JPEG fallback for this demand
        let (s2, a2) = transition_publisher(&s1, PublisherEvent::CaptureUnavailable(FallbackReason::OffscreenCapture));
        assert_eq!(s2.status, PublisherStatus::Fallback);
        assert_eq!(s2.stream_epoch, 2);
        assert!(s2.fallback_locked_for_demand);
        assert!(matches!(a2[0], PublisherAction::StartJpeg { reason: FallbackReason::OffscreenCapture, stream_epoch: 2, .. }));

        // Capture becoming available again during the same demand MUST NOT oscillate back to video
        let (s3, a3) = transition_publisher(&s2, PublisherEvent::CaptureAvailable);
        assert_eq!(s3.status, PublisherStatus::Fallback);
        assert_eq!(s3.stream_epoch, 2);
        assert!(a3.is_empty());

        // Dropping viewers to 0 unlocks fallback lock
        let (s4, a4) = transition_publisher(&s3, PublisherEvent::Demand(demand(0, MediaMode::H264, Quality::Balanced, 1)));
        assert_eq!(s4.status, PublisherStatus::Idle);
        assert!(!s4.fallback_locked_for_demand);
        assert_eq!(a4, vec![PublisherAction::StopCapture]);

        // New demand starts cleanly in H264 again at epoch 3
        let (s5, a5) = transition_publisher(&s4, PublisherEvent::Demand(demand(1, MediaMode::H264, Quality::High, 2)));
        assert_eq!(s5.status, PublisherStatus::Live);
        assert_eq!(s5.stream_epoch, 3);
        assert!(matches!(a5[0], PublisherAction::StartVideo { codec: VideoCodec::H264, quality: Quality::High, stream_epoch: 3 }));
    }

    #[test]
    fn encoder_failure_switches_to_jpeg_fallback() {
        let caps = Capabilities {
            codecs: vec![VideoCodec::H264],
            jpeg: true,
            max_width: None,
            max_height: None,
        };
        let s0 = create_publisher_state(Channel::ComputerUse, "win-1".into(), caps, Quality::Balanced);
        let (s1, _) = transition_publisher(&s0, PublisherEvent::Demand(demand(1, MediaMode::H264, Quality::Balanced, 1)));
        let (s2, a2) = transition_publisher(
            &s1,
            PublisherEvent::EncoderFailed {
                codec: VideoCodec::H264,
                reason: FallbackReason::EncoderInitFailed,
            },
        );
        assert_eq!(s2.status, PublisherStatus::Fallback);
        assert_eq!(s2.mode, MediaMode::Jpeg);
        assert_eq!(s2.stream_epoch, 2);
        assert!(matches!(
            a2[0],
            PublisherAction::StartJpeg {
                reason: FallbackReason::EncoderInitFailed,
                stream_epoch: 2,
                ..
            }
        ));
    }
}
