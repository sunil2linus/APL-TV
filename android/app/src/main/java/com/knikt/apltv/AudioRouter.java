package com.knikt.apltv;

import android.annotation.TargetApi;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import java.util.List;

/* Active audio output detection for libmpv / ExoPlayer routing across Android TV and Fire TV.
   Determines the currently routed USAGE_MEDIA / CONTENT_TYPE_MOVIE output rather than enumerating
   all plugged-in devices (e.g. a permanently attached USB headset dongle when output is set to HDMI). */
final class AudioRouter {
    private AudioRouter() {}

    static final class Profile {
        final boolean isHeadphones;
        final String deviceName;
        final String mpvAudioSpdif;
        final int maxChannels;

        Profile(boolean isHeadphones, String deviceName, String mpvAudioSpdif, int maxChannels) {
            this.isHeadphones = isHeadphones;
            this.deviceName = deviceName != null ? deviceName : "Default";
            this.mpvAudioSpdif = mpvAudioSpdif != null ? mpvAudioSpdif : "";
            this.maxChannels = maxChannels;
        }
    }

    private static Profile defaultProfile() {
        return new Profile(false, "Default", "ac3,eac3,dts", 6);
    }

    static Profile detect(Context ctx) {
        try {
            if (ctx == null) return defaultProfile();
            Context appCtx = ctx.getApplicationContext();
            if (appCtx == null) appCtx = ctx;

            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return defaultProfile();

            if (Build.VERSION.SDK_INT >= 23) {
                AudioDeviceInfo activeDevice = null;
                if (Build.VERSION.SDK_INT >= 33) {
                    activeDevice = Api33.getActiveMediaDevice(am);
                }
                if (activeDevice == null) {
                    activeDevice = Api23.probeRoutedDevice();
                }
                if (activeDevice != null) {
                    return Api23.classifyDevice(appCtx, activeDevice);
                }
            }

            return detectLegacy(appCtx, am);
        } catch (Throwable ignored) {
            return defaultProfile();
        }
    }

    static Object registerListener(Context ctx, Runnable onChanged) {
        if (ctx == null || onChanged == null || Build.VERSION.SDK_INT < 23) return null;
        try {
            Context appCtx = ctx.getApplicationContext();
            if (appCtx == null) appCtx = ctx;
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return null;
            return Api23.registerCallback(am, onChanged);
        } catch (Throwable ignored) {
            return null;
        }
    }

    static void unregisterListener(Context ctx, Object handle) {
        if (ctx == null || handle == null || Build.VERSION.SDK_INT < 23) return;
        try {
            Context appCtx = ctx.getApplicationContext();
            if (appCtx == null) appCtx = ctx;
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            Api23.unregisterCallback(am, handle);
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    private static Profile detectLegacy(Context ctx, AudioManager am) {
        if (am.isBluetoothA2dpOn()) {
            return new Profile(true, "Bluetooth Audio", "", 2);
        }
        if (am.isWiredHeadsetOn()) {
            return new Profile(true, "Wired Headset", "", 2);
        }

        Intent hdmi = getHdmiPlugIntent(ctx);
        if (hdmi != null) {
            int state = hdmi.getIntExtra(AudioManager.EXTRA_AUDIO_PLUG_STATE, 0);
            if (state == 1) {
                int[] encodings = hdmi.getIntArrayExtra(AudioManager.EXTRA_ENCODINGS);
                String spdif = buildSpdifList(encodings, null);
                int maxChannels = spdif.isEmpty() ? 2 : 8;
                return new Profile(false, "HDMI", spdif, maxChannels);
            }
            return new Profile(false, "Speaker", "", 2);
        }

        return defaultProfile();
    }

    private static Intent getHdmiPlugIntent(Context ctx) {
        try {
            return ctx.registerReceiver(null, new IntentFilter(AudioManager.ACTION_HDMI_AUDIO_PLUG));
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static String buildSpdifList(int[] primary, int[] secondary) {
        boolean ac3 = false;
        boolean eac3 = false;
        boolean dts = false;
        boolean dtsHd = false;
        boolean trueHd = false;

        int[][] sources = {primary, secondary};
        for (int[] encodings : sources) {
            if (encodings == null) continue;
            for (int enc : encodings) {
                if (enc == AudioFormat.ENCODING_AC3) {
                    ac3 = true;
                } else if (enc == AudioFormat.ENCODING_E_AC3 || enc == AudioFormat.ENCODING_E_AC3_JOC) {
                    eac3 = true;
                } else if (enc == AudioFormat.ENCODING_DTS) {
                    dts = true;
                } else if (enc == AudioFormat.ENCODING_DTS_HD) {
                    dtsHd = true;
                } else if (enc == AudioFormat.ENCODING_DOLBY_TRUEHD) {
                    trueHd = true;
                }
            }
        }

        StringBuilder sb = new StringBuilder();
        if (ac3) appendCodec(sb, "ac3");
        if (eac3) appendCodec(sb, "eac3");
        if (dts) appendCodec(sb, "dts");
        if (dtsHd) appendCodec(sb, "dts-hd");
        if (trueHd) appendCodec(sb, "truehd");
        return sb.toString();
    }

    private static void appendCodec(StringBuilder sb, String codec) {
        if (sb.length() > 0) sb.append(',');
        sb.append(codec);
    }

    @TargetApi(33)
    private static final class Api33 {
        static AudioDeviceInfo getActiveMediaDevice(AudioManager am) {
            try {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                        .build();
                List<AudioDeviceInfo> devices = am.getAudioDevicesForAttributes(attrs);
                if (devices != null) {
                    for (AudioDeviceInfo d : devices) {
                        if (d != null) return d;
                    }
                }
            } catch (Throwable ignored) {}
            return null;
        }
    }

    @TargetApi(23)
    private static final class Api23 {
        static AudioDeviceInfo probeRoutedDevice() {
            AudioTrack track = null;
            try {
                int minBuf = AudioTrack.getMinBufferSize(
                        48000,
                        AudioFormat.CHANNEL_OUT_STEREO,
                        AudioFormat.ENCODING_PCM_16BIT);
                if (minBuf <= 0) return null;

                int bufSize = Math.max(minBuf, 4096);
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                        .build();
                AudioFormat fmt = new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(48000)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                        .build();
                track = new AudioTrack.Builder()
                        .setAudioAttributes(attrs)
                        .setAudioFormat(fmt)
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .setBufferSizeInBytes(bufSize)
                        .build();
                if (track.getState() != AudioTrack.STATE_INITIALIZED) return null;

                byte[] silence = new byte[Math.min(bufSize, 1024)];
                track.write(silence, 0, silence.length);
                track.play();

                AudioDeviceInfo routed = null;
                if (Build.VERSION.SDK_INT >= 24) {
                    routed = track.getRoutedDevice();
                }
                if (routed == null) {
                    routed = track.getPreferredDevice();
                }
                return routed;
            } catch (Throwable ignored) {
                return null;
            } finally {
                if (track != null) {
                    try {
                        if (track.getState() == AudioTrack.STATE_INITIALIZED) {
                            track.stop();
                        }
                    } catch (Throwable ignored) {}
                    try {
                        track.release();
                    } catch (Throwable ignored) {}
                }
            }
        }

        @SuppressWarnings("deprecation")
        static Profile classifyDevice(Context ctx, AudioDeviceInfo device) {
            int type = device.getType();
            String name = deviceDisplayName(device, type);

            if (isHeadphoneType(type)) {
                return new Profile(true, name, "", 2);
            }

            int[] deviceEncodings = device.getEncodings();
            int[] hdmiEncodings = null;
            if (isHdmiType(type)) {
                Intent hdmi = getHdmiPlugIntent(ctx);
                if (hdmi != null && hdmi.getIntExtra(AudioManager.EXTRA_AUDIO_PLUG_STATE, 1) == 1) {
                    hdmiEncodings = hdmi.getIntArrayExtra(AudioManager.EXTRA_ENCODINGS);
                }
            }

            String spdif = buildSpdifList(deviceEncodings, hdmiEncodings);
            int maxChannels = spdif.isEmpty() ? 2 : 8;
            return new Profile(false, name, spdif, maxChannels);
        }

        private static boolean isHeadphoneType(int type) {
            return type == AudioDeviceInfo.TYPE_USB_HEADSET
                    || type == AudioDeviceInfo.TYPE_USB_DEVICE
                    || type == AudioDeviceInfo.TYPE_USB_ACCESSORY
                    || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                    || type == AudioDeviceInfo.TYPE_BLE_HEADSET
                    || type == AudioDeviceInfo.TYPE_WIRED_HEADSET
                    || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES;
        }

        private static boolean isHdmiType(int type) {
            return type == AudioDeviceInfo.TYPE_HDMI
                    || type == AudioDeviceInfo.TYPE_HDMI_ARC
                    || type == AudioDeviceInfo.TYPE_HDMI_EARC;
        }

        private static String deviceDisplayName(AudioDeviceInfo device, int type) {
            CharSequence product = device.getProductName();
            if (product != null) {
                String trimmed = product.toString().trim();
                if (!trimmed.isEmpty()) return trimmed;
            }
            switch (type) {
                case AudioDeviceInfo.TYPE_USB_HEADSET:
                case AudioDeviceInfo.TYPE_USB_DEVICE:
                case AudioDeviceInfo.TYPE_USB_ACCESSORY:
                    return "USB Headset";
                case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
                case AudioDeviceInfo.TYPE_BLE_HEADSET:
                    return "Bluetooth Audio";
                case AudioDeviceInfo.TYPE_WIRED_HEADSET:
                case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
                    return "Wired Headphones";
                case AudioDeviceInfo.TYPE_HDMI:
                    return "HDMI";
                case AudioDeviceInfo.TYPE_HDMI_ARC:
                    return "HDMI ARC";
                case AudioDeviceInfo.TYPE_HDMI_EARC:
                    return "HDMI eARC";
                case AudioDeviceInfo.TYPE_LINE_DIGITAL:
                    return "S/PDIF";
                case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER:
                    return "Speaker";
                case AudioDeviceInfo.TYPE_AUX_LINE:
                case AudioDeviceInfo.TYPE_LINE_ANALOG:
                    return "Line Out";
                default:
                    return "Audio Output";
            }
        }

        static Object registerCallback(AudioManager am, final Runnable onChanged) {
            AudioDeviceCallback cb = new AudioDeviceCallback() {
                @Override
                public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                    if (hasOutputDevice(addedDevices)) safeRun(onChanged);
                }

                @Override
                public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                    if (hasOutputDevice(removedDevices)) safeRun(onChanged);
                }
            };
            am.registerAudioDeviceCallback(cb, new Handler(Looper.getMainLooper()));
            return cb;
        }

        static void unregisterCallback(AudioManager am, Object handle) {
            if (handle instanceof AudioDeviceCallback) {
                am.unregisterAudioDeviceCallback((AudioDeviceCallback) handle);
            }
        }

        private static boolean hasOutputDevice(AudioDeviceInfo[] devices) {
            if (devices == null) return false;
            for (AudioDeviceInfo d : devices) {
                if (d != null && d.isSink()) return true;
            }
            return false;
        }

        private static void safeRun(Runnable r) {
            try {
                r.run();
            } catch (Throwable ignored) {}
        }
    }
}
