package org.flasharcade.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FlashArcadeRuntime")
public class FlashArcadeRuntimePlugin extends Plugin {

    @PluginMethod
    public void isPackageInstalled(PluginCall call) {
        String packageName = call.getString("packageName");
        if (packageName == null || packageName.trim().isEmpty()) {
            call.reject("packageName is required.");
            return;
        }

        boolean installed = checkPackageInstalled(packageName.trim());
        JSObject result = new JSObject();
        result.put("installed", installed);
        call.resolve(result);
    }

    @PluginMethod
    public void launchAirPackage(PluginCall call) {
        String packageName = call.getString("packageName");
        String deepLink = call.getString("deepLink");
        String titleSlug = call.getString("titleSlug", "");

        if (packageName == null || packageName.trim().isEmpty()) {
            call.reject("packageName is required.");
            return;
        }
        if (deepLink == null || deepLink.trim().isEmpty()) {
            call.reject("deepLink is required.");
            return;
        }

        String trimmedPkg = packageName.trim();
        String trimmedLink = deepLink.trim();
        JSObject result = new JSObject();

        if (!checkPackageInstalled(trimmedPkg)) {
            result.put("launched", false);
            result.put("message", "Companion package " + trimmedPkg + " is not installed on this device.");
            call.resolve(result);
            return;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmedLink));
            intent.setPackage(trimmedPkg);
            intent.addCategory(Intent.CATEGORY_DEFAULT);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            intent.putExtra("org.flasharcade.TITLE_SLUG", titleSlug);

            Activity activity = getActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                getContext().startActivity(intent);
            }

            result.put("launched", true);
            result.put("message", "Launched " + trimmedPkg + ".");
            call.resolve(result);
        } catch (ActivityNotFoundException ex) {
            result.put("launched", false);
            result.put("message", "Companion package " + trimmedPkg + " does not accept flasharcade://launch intents.");
            call.resolve(result);
        } catch (Exception ex) {
            result.put("launched", false);
            result.put("message", "Failed to launch companion package: " + ex.getMessage());
            call.resolve(result);
        }
    }

    @PluginMethod
    public void setLandscapeMode(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }

        activity.runOnUiThread(() -> {
            if (enabled) {
                activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            } else {
                activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
            call.resolve();
        });
    }

    private boolean checkPackageInstalled(String packageName) {
        PackageManager pm = getContext().getPackageManager();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0));
            } else {
                pm.getPackageInfo(packageName, 0);
            }
            return true;
        } catch (PackageManager.NameNotFoundException ex) {
            return false;
        }
    }
}
