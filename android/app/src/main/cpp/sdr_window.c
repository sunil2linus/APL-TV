#include <android/native_window_jni.h>
#include <android/data_space.h>
#include <jni.h>

// Only the Media3 RGB window is tagged. Avoid retaining a Surface across player changes.
JNIEXPORT jint JNICALL
Java_com_knikt_apltv_SdrWindow_access(JNIEnv *env, jclass unused, jobject surface, jint space) {
    (void) unused;
    ANativeWindow *window = ANativeWindow_fromSurface(env, surface);
    if (!window) return -10001;
    int result = space < 0 ? ANativeWindow_getBuffersDataSpace(window)
                           : ANativeWindow_setBuffersDataSpace(window, space);
    ANativeWindow_release(window);
    return result;
}

JNIEXPORT jint JNICALL
Java_com_knikt_apltv_SdrWindow_wideSpace(JNIEnv *env, jclass unused) {
    (void) env;
    (void) unused;
    return ADATASPACE_BT2020;
}
