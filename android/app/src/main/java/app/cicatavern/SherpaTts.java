package app.cicatavern;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;

import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 离线 TTS (sherpa-onnx vits-piper, zh_CN-huayan): the model files come in the APK's assets
 * (nodejs-project/tts/zh-huayan, staged by android/scripts/stage-node.mjs) and are already
 * extracted to files/nodejs-project/ by NodeRuntime before Node starts. Synthesis runs on its
 * own thread; a stop request interrupts the current generation and cuts the playback.
 */
final class SherpaTts {
    private static OfflineTts tts;
    private static boolean failed;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor(r -> new Thread(r, "sherpa-tts"));
    private static volatile AudioTrack track;
    private static final AtomicBoolean STOPPED = new AtomicBoolean(false);

    private SherpaTts() {}

    /** True when the model files are there and the engine could be created. */
    static synchronized boolean ready(File files) {
        if (tts != null) return true;
        if (failed) return false;
        try {
            File dir = new File(files, "nodejs-project/tts/zh-huayan");
            File model = new File(dir, "zh_CN-huayan-medium.onnx");
            File tokens = new File(dir, "tokens.txt");
            File espeak = new File(dir, "espeak-ng-data");
            if (!model.isFile() || !tokens.isFile() || !espeak.isDirectory()) {
                failed = true;
                return false;
            }
            OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig(model.getAbsolutePath(), "", tokens.getAbsolutePath(), espeak.getAbsolutePath(), "", 0.667f, 0.8f, 1.0f);
            OfflineTtsModelConfig modelConfig = new OfflineTtsModelConfig(vits, 2, false, "cpu");
            tts = new OfflineTts(null, new OfflineTtsConfig(modelConfig, "", "", 1));
            return true;
        } catch (Throwable e) {
            failed = true;
            return false;
        }
    }

    /** speed 0.2..3 (1 = normal), gain 1 = unchanged; single speaker (huayan), sid 0. */
    static void speak(File files, String text, float speed, float gain, java.util.function.BooleanSupplier onEnd) {
        STOPPED.set(false);
        EXECUTOR.execute(() -> {
            boolean ok = false;
            try {
                OfflineTts engine = ready(files) ? tts : null;
                if (engine == null) return;
                float limited = Math.max(0.2f, Math.min(3f, speed));
                com.k2fsa.sherpa.onnx.GeneratedAudio audio = engine.generateWithCallback(text, 0, limited, samples -> STOPPED.get() ? 1 : 0);
                if (STOPPED.get()) return;
                play(audio.samples, audio.sampleRate, gain);
                ok = !STOPPED.get();
            } catch (Throwable e) {
                ok = false;
            } finally {
                onEnd.getAsBoolean();
            }
        });
    }

    /** Samples → AudioTrack as 16-bit PCM (the float write overload is version-sensitive); keeps a reference so stop() can cut it. */
    private static void play(float[] samples, int sampleRate, float gain) {
        short[] sized = new short[samples.length];
        for (int i = 0; i < samples.length; i++) {
            float v = samples[i] * gain;
            sized[i] = (short) Math.max(-32768, Math.min(32767, Math.round(v * 32767f)));
        }
        AudioFormat format = new AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(sampleRate)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build();
        int bytes = sized.length * 2;
        AudioTrack player = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(format)
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(Math.max(bytes, 4096))
            .build();
        track = player;
        player.write(sized, 0, sized.length);
        player.play();
        // The page's next block waits for onend; wait here so the executor stays serial.
        try {
            while (player.getPlaybackHeadPosition() < sized.length && !STOPPED.get()) Thread.sleep(60);
        } catch (InterruptedException ignored) {}
        try {
            player.stop();
            player.release();
        } catch (IllegalStateException ignored) {}
        track = null;
    }

    /** Cut the current generation and the playback. */
    static void stop() {
        STOPPED.set(true);
        try {
            if (track != null) {
                track.pause();
                track.flush();
            }
        } catch (IllegalStateException ignored) {}
    }
}
