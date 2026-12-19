package com.knikt.apltv;

import java.util.*;
import java.lang.reflect.*;

/** Offline regression for late UHD indexes and duplicate releases. No real sources or keys. */
public final class ScraperChecks {
    public static void main(String[] args) throws Exception {
        Class<?> hit = Class.forName("com.knikt.apltv.Scraper$Hit");
        Constructor<?> make = hit.getDeclaredConstructor(String.class, String.class, long.class, int.class, String.class);
        Method merge = Scraper.class.getDeclaredMethod("mergeHits", Map.class, List.class, boolean.class);
        Method enough = Scraper.class.getDeclaredMethod("enoughForEarlyExit", Map.class);
        make.setAccessible(true);
        merge.setAccessible(true);
        enough.setAccessible(true);
        Map<String,Object> hits = new HashMap<>();
        String[] names = {"1080p", "1080p", "1080p", "1080p", "2160p CAM", "2160p", "1080p"};
        for (int i = 0; i < names.length; i++) {
            String key = String.format("%040x", Math.min(i+1,6));
            Object h = make.newInstance(key, "Sample " + names[i], 4000000000L, i+1, "test");
            merge.invoke(null, hits, Collections.singletonList(h), false);
            if ((boolean)enough.invoke(null, hits) != (i >= 5)) throw new AssertionError("candidate " + i);
        }
        if (hits.size() != 6) throw new AssertionError("duplicate");
        System.out.println("Late UHD, CAM and duplicate resolution checks passed");
    }
}
