"use client";

import { useEffect, useRef, useState } from "react";
import { SelectVideoScreen } from "@/components/capture/SelectVideoScreen";
import { PlayingScreen } from "@/components/capture/PlayingScreen";
import { WhyScreen } from "@/components/capture/WhyScreen";
import { SurprisingScreen } from "@/components/capture/SurprisingScreen";
import { TagsScreen } from "@/components/capture/TagsScreen";
import { EndingScreen } from "@/components/capture/EndingScreen";
import { DoneScreen } from "@/components/capture/DoneScreen";
import { GradientOrbs } from "@/components/capture/GradientOrbs";
import { ContextScrubber } from "@/components/capture/ContextScrubber";
import { YouTubePlayer } from "@/components/video/YouTubePlayer";
import type { YouTubePlayerHandle } from "@/components/video/YouTubePlayer";
import { CaptureTopbar } from "@/components/capture/CaptureTopbar";
import { formatMomentLabel } from "@/lib/time";
import { CloseIcon } from "@/components/ui/icons";
import { useCaptureState } from "@/hooks/useCaptureState";
import { useVideoPlayer } from "@/hooks/useVideoPlayer";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import type { Video } from "@/lib/types";
import type { Audience } from "@/lib/audience";

// The whole capture flow, shared by the expert site (`app/page.tsx`) and the
// student site (`app/student/page.tsx`). Student mode reads/writes its own
// Airtable tables and ends at Why: Why's button saves directly, skipping
// Surprising/Tags/Ending, and voice recordings aren't uploaded (transcript
// only).
export function CaptureApp({ audience }: { audience: Audience }) {
  const isStudent = audience === "student";
  const captureState = useCaptureState(
    isStudent ? "capoeira-capture-state-student" : "capoeira-capture-state"
  );
  const videoPlayer = useVideoPlayer();
  const isDesktop = useIsDesktop();
  const playerRef = useRef<YouTubePlayerHandle>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [videosLoading, setVideosLoading] = useState(true);
  const [videosError, setVideosError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Held outside useCaptureState because it's a Blob, not JSON-serializable
  // (useCaptureState persists its state to localStorage on every change).
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  // Reflects YouTube's actual play state, including playback resumed via
  // the iframe's own native center button while frozen (invisible to our
  // `playing` prop otherwise) — drives the context scrubber during capture.
  const [videoPlaying, setVideoPlaying] = useState(false);
  // On mobile the player unmounts after Why (Surprising/Tags/Ending/Done
  // are text-only). After "Back to Jogo", remount at this timestamp so the
  // timeline doesn't jump back to 0:00. Desktop keeps the player mounted,
  // so the playhead is already in place and this is unused there.
  // Tied to videoId so a stale time can't seek a different jogo.
  const [resumeAt, setResumeAt] = useState<{
    videoId: string;
    time: number;
  } | null>(null);

  // "why", "surprising", "tags", and "ending" are all the dark, orb-backed
  // capture screens; "surprising"/"tags"/"ending" are text-only (no video/
  // timeline) below 1024px, so they're excluded from `showVideo` there.
  const isCapturePhase =
    captureState.phase === "why" ||
    captureState.phase === "surprising" ||
    captureState.phase === "tags" ||
    captureState.phase === "ending";
  // At desktop widths every non-select phase gets a video column (see the
  // two-column capture-shell layout below) — this function only ever runs
  // past the `phase === "select"` early return, so `isDesktop` alone
  // correctly means "all six remaining phases" once true.
  const showVideo =
    isDesktop || captureState.phase === "playing" || captureState.phase === "why";
  const showTopControls = captureState.phase === "playing" || isCapturePhase;
  // Done gets the same dark background as Playing/why/surprising/tags/ending
  // above, but no CaptureTopbar/video (so it's kept out of isCapturePhase).
  const showDarkBackground = showTopControls || captureState.phase === "done";
  // Orbs stay off Playing (unchanged from before) but extend to Done.
  const showOrbs = isCapturePhase || captureState.phase === "done";

  // Playing/Why/Surprising/Tags/Ending/Done paint an ink background on their
  // own root div, but that div is only as tall as its content — on mobile
  // Safari, rubber-band overscroll past the top/bottom reveals whatever's
  // behind it, which is `body`'s own background. Body defaults to the light
  // `--canvas` (right for the Select screen's desktop wash), so without this
  // it flashed white during a bounce on every dark screen. Syncing body's
  // background to match keeps the black + blurred-orb backdrop looking
  // infinite regardless of scroll position.
  useEffect(() => {
    document.body.style.backgroundColor = showDarkBackground
      ? "var(--ink)"
      : "";
    return () => {
      document.body.style.backgroundColor = "";
    };
  }, [showDarkBackground]);

  useEffect(() => {
    fetch(`/api/videos?audience=${audience}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.error) {
          setVideosError(data.error);
        } else {
          setVideos(data.videos || []);
        }
        setVideosLoading(false);
      })
      .catch(() => {
        setVideosError("Failed to reach the server");
        setVideosLoading(false);
      });
  }, [audience]);

  const selectedVideoData = videos.find(
    (v) => v.videoId === captureState.selectedVideo
  );

  // Start playing as soon as a video is chosen — but not when a saved
  // draft restores straight into a capture phase, where the video should
  // stay paused on the frozen moment.
  useEffect(() => {
    if (captureState.selectedVideo && captureState.phase === "playing") {
      videoPlayer.setPlaying(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureState.selectedVideo]);

  // If a restored draft's video is gone from the list (e.g. removed from
  // Airtable), drop the draft rather than leaving stale frozenAt/answers
  // behind for whichever video gets picked next.
  useEffect(() => {
    if (
      !videosLoading &&
      captureState.selectedVideo &&
      !videos.some((v) => v.videoId === captureState.selectedVideo)
    ) {
      captureState.backToSelect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videosLoading, videos, captureState.selectedVideo]);

  // Deep link from the reader app: `?video=<videoId>` opens that video
  // straight on Playing, skipping the Select screen. Read once, after the
  // draft is restored and the list has loaded. A draft already in progress
  // on that same video is kept; otherwise the link wins. The param is then
  // stripped so a reload doesn't re-apply it over newer progress.
  const deepLinkHandled = useRef(false);
  useEffect(() => {
    if (deepLinkHandled.current || !captureState.hydrated || videosLoading) return;
    deepLinkHandled.current = true;
    const url = new URL(window.location.href);
    const linkedVideo = url.searchParams.get("video");
    if (!linkedVideo) return;
    url.searchParams.delete("video");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    if (!videos.some((v) => v.videoId === linkedVideo)) return;
    const continuingDraft =
      captureState.selectedVideo === linkedVideo && captureState.phase !== "select";
    if (continuingDraft) return;
    captureState.backToSelect();
    captureState.setSelectedVideo(linkedVideo);
    captureState.setPhase("playing");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureState.hydrated, videosLoading, videos]);

  // Poll the real player position while actively playing, to drive the
  // scrub row and give the freeze button an accurate timestamp.
  useEffect(() => {
    if (captureState.phase === "playing") {
      const id = setInterval(() => {
        setCurrentTime(playerRef.current?.getCurrentTime() ?? 0);
        setDuration(playerRef.current?.getDuration() ?? 0);
      }, 250);
      return () => clearInterval(id);
    }
    // During capture (why/q1/q2/q3) the app's own transport is hidden, but
    // the frozen frame can still be resumed via YouTube's native center
    // button — keep the context scrubber's head advancing when that happens.
    if (isCapturePhase && videoPlaying) {
      const id = setInterval(() => {
        setCurrentTime(playerRef.current?.getCurrentTime() ?? 0);
      }, 250);
      return () => clearInterval(id);
    }
    // Duration is otherwise only read while Playing — a draft restored
    // straight into a capture phase (skipping Playing and handleFreeze)
    // needs it fetched once the player's ready, and the scrubber head lined
    // up with the frozen moment.
    if (isCapturePhase && duration === 0) {
      const id = setInterval(() => {
        setDuration(playerRef.current?.getDuration() ?? 0);
        setCurrentTime(captureState.frozenAt ?? 0);
      }, 250);
      return () => clearInterval(id);
    }
  }, [captureState.phase, captureState.frozenAt, isCapturePhase, videoPlaying, duration]);

  // Hold off until any saved draft has been restored, so the Select screen
  // doesn't flash (with an empty name field) before jumping to the draft.
  if (!captureState.hydrated) return null;

  if (captureState.phase === "select" || !selectedVideoData) {
    return (
      <SelectVideoScreen
        audience={audience}
        videos={videos}
        loading={videosLoading}
        error={videosError}
        onStartAnnotating={(videoId) => {
          captureState.setSelectedVideo(videoId);
          captureState.setPhase("playing");
        }}
        onVideoAdded={(video) => setVideos((prev) => [video, ...prev])}
        annotatorName={captureState.annotatorName}
        onAnnotatorNameChange={captureState.setAnnotatorName}
      />
    );
  }

  const handleFreeze = () => {
    const frozenTime = playerRef.current?.getCurrentTime() ?? 0;
    captureState.setFrozenAt(frozenTime);
    // Keeps the context scrubber's head exactly aligned with the red dot
    // at the moment of freezing, rather than waiting for the next poll tick.
    setCurrentTime(frozenTime);
    captureState.setPhase("why");
    videoPlayer.setPlaying(false);
  };

  const handleCancel = () => {
    captureState.cancel();
    videoPlayer.setPlaying(true);
    setSaveError(null);
    setAudioBlob(null);
  };

  const handleSeek = (seconds: number) => {
    playerRef.current?.seekTo(seconds);
    setCurrentTime(seconds);
  };

  // Lets the annotator fine-tune the frozen moment from the Why screen: play
  // or scrub to a better spot, then tap the "Move freeze to m:ss" tag that
  // appears once they settle there.
  const handleRepositionFreeze = (seconds: number) => {
    captureState.setFrozenAt(seconds);
  };

  const handleSkip = (delta: number) => {
    handleSeek(Math.max(0, Math.min(duration || Infinity, currentTime + delta)));
  };

  const handleSaveMoment = async () => {
    if (captureState.frozenAt === null) return;
    setSaving(true);
    setSaveError(null);
    const { whyMode, whyText, transcript, tags, surprising, endingType } =
      captureState.answers;
    try {
      const response = await fetch(`/api/moments?audience=${audience}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId: captureState.selectedVideo,
          videoTitle: selectedVideoData?.videoTitle,
          momentTimestamp: captureState.frozenAt,
          momentEndTimestamp: captureState.endAt,
          momentLabel: formatMomentLabel(captureState.frozenAt, captureState.endAt),
          annotatorName: captureState.annotatorName,
          whyMode,
          transcript,
          whyText,
          tags,
          surprising,
          endingType,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Failed to save annotation");
      }

      // Student site keeps the transcript only, not the recording.
      if (!isStudent && audioBlob && data.moment?.id) {
        try {
          const audioForm = new FormData();
          audioForm.append("audio", audioBlob, "recording.webm");
          await fetch(`/api/moments/${data.moment.id}/audio`, {
            method: "POST",
            body: audioForm,
          });
        } catch (audioError) {
          console.error("Attach audio error:", audioError);
        }
      }

      captureState.setPhase("done");
    } catch {
      setSaveError("Couldn't save — check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  // Playing/Why keep the pre-grid side padding so the video frame's on-screen
  // width stays pixel-identical; Tags/Done (no video on screen) use the new
  // grid values. Why's top clearance is pulled up from Playing's (84px) to
  // 32px so the typed-input fallback isn't pushed below the fold. Unused at
  // desktop widths — the capture-shell manages its own padding there.
  const sidePadding = showVideo ? "var(--side-padding-video)" : "var(--side-padding)";
  const topClearance =
    captureState.phase === "why"
      ? "var(--top-clearance-why)"
      : showVideo
        ? "var(--top-clearance-video)"
        : "var(--top-clearance)";

  // Desktop-only (see .capture-topbar-back in globals.css) — drives
  // CaptureTopbar's "back" variant, the only back button left in the
  // capture flow (see the 2026-09-16 CLAUDE.md entry). Why's "back" is
  // actually a cancel-back-to-Playing (same as the X button); the rest
  // step back one capture phase.
  const topbarOnBack =
    captureState.phase === "why"
      ? handleCancel
      : captureState.phase === "surprising"
        ? () => captureState.setPhase("why")
        : captureState.phase === "tags"
          ? () => captureState.setPhase("surprising")
          : captureState.phase === "ending"
            ? () => captureState.setPhase("tags")
            : undefined;

  // Student site only: a title on Playing, so someone arriving from the
  // reader's "Try the annotation tool" link (which skips the Select screen)
  // knows where they are. The expert site shows no title here.
  const playingTitleNode =
    isStudent && captureState.phase === "playing" ? (
      <h1
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 900,
          fontSize: isDesktop ? "36px" : "28px",
          lineHeight: 1,
          letterSpacing: "-0.5px",
          color: "var(--on-dark)",
          // Desktop: cancel the column's --side-padding-video, the same way
          // YouTubePlayer goes full-bleed, so the title lines up with the
          // video's left edge.
          margin: isDesktop ? "0 0 32px calc(-1 * var(--side-padding-video))" : 0,
        }}
      >
        Annotate a jogo
      </h1>
    ) : null;

  const topbarNode = showTopControls ? (
    isCapturePhase ? (
      <CaptureTopbar
        frozenAt={captureState.frozenAt}
        endAt={captureState.endAt}
        formatTime={videoPlayer.formatPreciseTime}
        onCancel={handleCancel}
        onBack={topbarOnBack}
      />
    ) : captureState.phase === "playing" ? (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: isStudent && !isDesktop ? "space-between" : "flex-end",
          gap: "16px",
          // Student mobile: the 28px title is centered against the 34px close
          // button, so its box ends 3px above this row's bottom. 29px here
          // puts the title box exactly 32px (grid xl) above the video.
          marginBottom: isStudent && !isDesktop ? "29px" : "16px",
          // Student mobile: cancel the page's --side-padding-video so the
          // title and close button sit flush with the full-bleed video's
          // edges, the same way YouTubePlayer goes full-bleed.
          marginInline:
            isStudent && !isDesktop ? "calc(-1 * var(--side-padding-video))" : undefined,
        }}
      >
        {/* Mobile: the student title shares the close button's row. Desktop
            renders it above the video instead (see playingTitleNode). */}
        {!isDesktop && playingTitleNode}
        <button
          className="icon-btn"
          onClick={() => captureState.backToSelect()}
          aria-label="Back to video selection"
          style={{
            width: "34px",
            height: "34px",
            borderRadius: "50%",
            border: "1px solid var(--hairline-light)",
            backgroundColor: "rgba(255, 255, 255, 0.08)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <CloseIcon size={16} color="var(--on-dark)" />
        </button>
      </div>
    ) : null
  ) : null;

  // Deliberately not nested inside `showTopControls` — Done has no topbar
  // (showTopControls is false for it) but does get a video at desktop
  // widths (showVideo is true there via `isDesktop`), so video visibility
  // and topbar visibility are independent above 1024px even though every
  // phase where they overlap below 1024px (playing, why) happens to have
  // both true together.
  const videoNode = showVideo ? (
    <>
      <YouTubePlayer
        ref={playerRef}
        youtubeId={selectedVideoData.youtubeId}
        playing={videoPlayer.playing}
        frozenAt={captureState.frozenAt}
        initialTime={
          resumeAt?.videoId === captureState.selectedVideo
            ? resumeAt.time
            : null
        }
        onFreeze={captureState.phase === "playing" ? handleFreeze : undefined}
        onPlayStateChange={setVideoPlaying}
        variant={captureState.phase === "playing" ? "default" : "card"}
        // Why reuses the mute state set on the preceding Playing screen
        // (same player instance persists across the transition) instead of
        // showing its own redundant speaker button.
        showMuteButton={captureState.phase !== "why"}
      />
      {captureState.frozenAt !== null && (
        <ContextScrubber
          frozenAt={captureState.frozenAt}
          duration={duration}
          value={currentTime}
          onSeek={handleSeek}
          playing={videoPlaying}
          onRepositionFreeze={handleRepositionFreeze}
          endAt={captureState.endAt}
          onSetEnd={captureState.setEndAt}
          // Only Why lets the user move the frozen moment — Surprising/
          // Tags/Ending/Done keep the video+scrubber mounted for
          // continuity, but it's preview-only there (see ContextScrubber's
          // canReposition doc).
          canReposition={captureState.phase === "why"}
        />
      )}
    </>
  ) : null;

  const phaseNode = (
    <div key={captureState.phase} className="screen-enter">
      {captureState.phase === "playing" && (
        <PlayingScreen
          playing={videoPlayer.playing}
          onPlayingChange={videoPlayer.setPlaying}
          currentTime={currentTime}
          duration={duration}
          onSeek={handleSeek}
          onSkip={handleSkip}
          onSetPlaybackRate={(rate) => playerRef.current?.setPlaybackRate(rate)}
          formatTime={videoPlayer.formatTime}
        />
      )}

      {captureState.phase === "why" && (
        <WhyScreen
          whyMode={captureState.answers.whyMode}
          whyText={captureState.answers.whyText}
          transcript={captureState.answers.transcript}
          onWhyModeChange={(mode) => captureState.updateAnswer("whyMode", mode)}
          onWhyTextChange={(text) => captureState.updateAnswer("whyText", text)}
          onTranscriptChange={(transcript) => captureState.updateAnswer("transcript", transcript)}
          onAudioRecorded={setAudioBlob}
          onNext={isStudent ? handleSaveMoment : () => captureState.setPhase("surprising")}
          primaryLabel={isStudent ? "Save" : "Continue"}
          saving={saving}
          saveError={saveError}
        />
      )}

      {captureState.phase === "surprising" && (
        <SurprisingScreen
          surprising={captureState.answers.surprising}
          onSurprisingChange={(value) => captureState.updateAnswer("surprising", value)}
          onNext={() => captureState.setPhase("tags")}
        />
      )}

      {captureState.phase === "tags" && (
        <TagsScreen
          selectedTags={captureState.answers.tags}
          onToggleTag={(value) => {
            const current = captureState.answers.tags;
            captureState.updateAnswer(
              "tags",
              current.includes(value)
                ? current.filter((t) => t !== value)
                : [...current, value]
            );
          }}
          onNext={() => captureState.setPhase("ending")}
        />
      )}

      {captureState.phase === "ending" && (
        <EndingScreen
          endingType={captureState.answers.endingType}
          onEndingTypeChange={(value) => captureState.updateAnswer("endingType", value)}
          onSave={handleSaveMoment}
          saving={saving}
          saveError={saveError}
        />
      )}

      {captureState.phase === "done" && captureState.frozenAt !== null && (
        <DoneScreen
          phase={captureState.phase}
          momentLabel={formatMomentLabel(captureState.frozenAt, captureState.endAt)}
          onBackToJogo={() => {
            // Prefer the live playhead (last scrub / freeze on Why — still
            // held in currentTime on mobile after the player unmounted);
            // fall back to the saved span end or freeze point.
            const at =
              currentTime > 0
                ? currentTime
                : (captureState.endAt ?? captureState.frozenAt);
            const videoId = captureState.selectedVideo;
            captureState.resetForNextMoment();
            videoPlayer.setPlaying(true);
            setAudioBlob(null);
            if (at != null && at > 0 && videoId) {
              setResumeAt({ videoId, time: at });
              setCurrentTime(at);
              // Desktop: player stayed mounted through Done, so seek it
              // directly. Mobile: player remounts and reads resumeAt via
              // YouTubePlayer's initialTime on ready.
              playerRef.current?.seekTo(at);
            }
          }}
          onAnnotateNewVideo={() => {
            captureState.backToSelect();
            setAudioBlob(null);
          }}
        />
      )}
    </div>
  );

  return (
    <div
      style={{
        padding: isDesktop ? 0 : sidePadding,
        paddingTop: isDesktop ? 0 : topClearance,
        minHeight: "100vh",
        position: "relative",
        overflow: "hidden",
        backgroundColor: showDarkBackground ? "var(--ink)" : undefined,
      }}
    >
      {showOrbs && <GradientOrbs />}

      {isDesktop ? (
        <div className="capture-shell">
          <div className="capture-shell-video">
            {/* Why/Surprising/Tags/Ending only: back button moves here,
                left-aligned to the video column, instead of the right-hand
                panel — see the 2026-09-16 CLAUDE.md entries. Kept out of
                the centered media wrapper below so it stays pinned to the
                column's top-left regardless of video height. */}
            {isCapturePhase && (
              <CaptureTopbar variant="back" onCancel={handleCancel} onBack={topbarOnBack} />
            )}
            <div
              className="capture-shell-video-media"
              style={
                isCapturePhase
                  ? {
                      // Why/Surprising/Tags/Ending only: top-aligned instead
                      // of vertically centered, so the badge+video block
                      // lines up with the right-hand panel's headline (which
                      // has always just flowed from the top) rather than
                      // floating in the middle of the column — see the
                      // 2026-09-16 CLAUDE.md entry. Playing/Done (this style
                      // override doesn't apply to them) keep centering,
                      // unchanged.
                      justifyContent: "flex-start",
                      // 24px on top of the back button row's own 16px
                      // marginBottom, for more breathing room between the
                      // back button and the Frozen badge below it.
                      marginTop: "24px",
                    }
                  : undefined
              }
            >
              {/* The Frozen badge itself sits inside the centered media
                  wrapper, immediately above the video — 24px gap, flush
                  with the video frame's own left edge — rather than pinned
                  to the column's top like the back button above, so it
                  travels with the video instead of floating independently
                  of it. Replicates YouTubePlayer.tsx's own full-bleed
                  cancellation of --side-padding-video (so this wrapper's
                  left edge lines up with the video's outer edge), plus the
                  "card" variant's own 14px left inset and extra vertical
                  offset — every isCapturePhase screen (Why/Surprising/Tags/
                  Ending) now renders YouTubePlayer's "card" variant (the
                  "default" variant's corner brackets/opaque bands were
                  removed from everywhere but Playing), so the same 14px/6px
                  values apply to all of them, not just Why. Measured
                  in-browser (Playwright) against the "card" variant's actual
                  rendered video box to land on exactly 24px of visible gap
                  and 0px of left offset, rather than trusting the
                  arithmetic alone. */}
              {isCapturePhase && (
                <div
                  style={{
                    width: "calc(100% + 2 * var(--side-padding-video))",
                    marginLeft: "calc(-1 * var(--side-padding-video))",
                    paddingLeft: "14px",
                    marginBottom: "6px",
                    boxSizing: "border-box",
                  }}
                >
                  <CaptureTopbar
                    variant="frozenBadge"
                    frozenAt={captureState.frozenAt}
                    endAt={captureState.endAt}
                    formatTime={videoPlayer.formatPreciseTime}
                    onCancel={handleCancel}
                  />
                </div>
              )}
              {playingTitleNode}
              {videoNode}
              {/* Playing's whole phaseNode is transport controls (speed/
                  skip/play/scrub) for the video above it — on desktop they
                  belong directly under the video, not in the otherwise-empty
                  right-hand panel (where every other phase's phaseNode is
                  genuinely separate capture UI, not video-adjacent). */}
              {captureState.phase === "playing" && phaseNode}
            </div>
          </div>
          <div className="capture-shell-panel">
            {isCapturePhase ? <CaptureTopbar variant="close" onCancel={handleCancel} /> : topbarNode}
            {/* isCapturePhase only: 40px (24px + a later +16px) further
                down than the close button's own row, so the panel's
                headline sits below the video column's Frozen badge instead
                of exactly flush with it — see the 2026-09-16 CLAUDE.md
                entries. Done (not isCapturePhase) keeps flowing directly
                under its own (absent) topbar, unaffected. */}
            {captureState.phase !== "playing" && (
              <div style={{ marginTop: isCapturePhase ? "40px" : undefined }}>{phaseNode}</div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ position: "relative" }}>
          {showTopControls && (
            <>
              {topbarNode}
              {videoNode}
            </>
          )}
          {phaseNode}
        </div>
      )}
    </div>
  );
}
