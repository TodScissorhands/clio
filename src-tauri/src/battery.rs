//! Whether the computer runs on its own battery, for the idle art, which
//! holds still then (`src/platform/battery.ts`). WebKitGTK tells pages nothing
//! about the battery, so the shell asks here every few seconds while the art
//! is on screen. All the page gets is one yes or no.
//!
//! Linux only: `/sys/class/power_supply` has a folder for each supply, with a
//! small text file for each fact
//! (<https://docs.kernel.org/power/power_supply_class.html>). Where there is no
//! such folder, no battery, or nothing readable, the answer is no and the art
//! moves. The rule follows systemd's `on_ac_power()`: a charger that is connected
//! settles it, whatever the battery says.
//!
//! Windows should need nothing here (untested, there is no Windows build):
//! WebView2 has the page API that WebKitGTK lacks (`navigator.getBattery`), and
//! the idle module listens to it.
use std::fs;
use std::path::Path;
use tauri::Webview;

const SUPPLIES: &str = "/sys/class/power_supply";

#[tauri::command]
pub async fn on_battery(webview: Webview) -> Result<bool, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "read the battery")?;
    // Off the main thread: a laptop's firmware can take a while to answer.
    super::blocking_io(|| Ok(discharging(Path::new(SUPPLIES)))).await
}

fn discharging(supplies: &Path) -> bool {
    let Ok(entries) = fs::read_dir(supplies) else { return false };
    let mut batteries = Vec::new();
    for supply in entries.flatten().map(|entry| entry.path()) {
        let fact = |name: &str| fs::read_to_string(supply.join(name)).map(|text| text.trim().to_owned()).unwrap_or_default();
        // A mouse, keyboard, headset or pen: it powers itself, not the computer.
        if fact("scope") == "Device" { continue; }
        match fact("type").as_str() {
            "Battery" => batteries.push(supply),
            // A desktop's backup supply is not a laptop's battery.
            "" | "UPS" => {}
            // A charger, by its own socket, USB or wireless. 2 is a USB charger with an adjustable voltage.
            _ => if matches!(fact("online").as_str(), "1" | "2") { return false; }
        }
    }
    // Last, and only without a charger: this is the read that asks the firmware.
    batteries.iter().any(|battery| fs::read_to_string(battery.join("status")).is_ok_and(|status| status.trim() == "Discharging"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::TestDirectory;

    /// A power-supply folder as the kernel lays it out: each supply's facts.
    fn supplies(list: &[(&str, &[(&str, &str)])]) -> TestDirectory {
        let root = TestDirectory::new();
        for (name, facts) in list {
            fs::create_dir(root.0.join(name)).unwrap();
            for (fact, value) in *facts { fs::write(root.0.join(name).join(fact), format!("{value}\n")).unwrap(); }
        }
        root
    }

    type Facts<'a> = &'a [(&'a str, &'a str)];
    const UNPLUGGED: Facts = &[("type", "Mains"), ("online", "0")];
    const PLUGGED: Facts = &[("type", "Mains"), ("online", "1")];
    const DRAINING: Facts = &[("type", "Battery"), ("status", "Discharging")];
    const FULL: Facts = &[("type", "Battery"), ("status", "Full")];
    const MOUSE: Facts = &[("type", "Battery"), ("scope", "Device"), ("status", "Discharging")];

    fn answer(list: &[(&str, Facts)]) -> bool { discharging(&supplies(list).0) }

    #[test]
    fn a_laptop_is_on_battery_only_without_its_charger() {
        assert!(answer(&[("AC", UNPLUGGED), ("BAT0", DRAINING)]));
        assert!(!answer(&[("AC", PLUGGED), ("BAT0", &[("type", "Battery"), ("status", "Charging")])]));
        // Held at a charge limit.
        assert!(!answer(&[("AC", PLUGGED), ("BAT0", &[("type", "Battery"), ("status", "Not charging")])]));
        // A charger too weak for the load is still plugged in.
        assert!(!answer(&[("AC", PLUGGED), ("BAT0", DRAINING)]));
        // No charger listed at all: the battery alone tells.
        assert!(answer(&[("BAT0", DRAINING)]));
        assert!(!answer(&[("BAT0", FULL)]));
    }

    #[test]
    fn one_of_two_batteries_or_usb_chargers_is_enough() {
        assert!(answer(&[("AC", UNPLUGGED), ("BAT0", FULL), ("BAT1", DRAINING)]));
        let usb = |online| [("type", "USB"), ("online", online)];
        assert!(answer(&[("AC", UNPLUGGED), ("usb1", &usb("0")), ("usb2", &usb("0")), ("BAT0", DRAINING)]));
        for online in ["1", "2"] {
            assert!(!answer(&[("AC", UNPLUGGED), ("usb1", &usb("0")), ("usb2", &usb(online)), ("BAT0", DRAINING)]), "{online}");
        }
    }

    #[test]
    fn a_mouse_or_keyboard_is_not_the_computers_battery() {
        assert!(!answer(&[("hidpp_battery_0", MOUSE)]));
        assert!(!answer(&[("AC", PLUGGED), ("BAT0", FULL), ("hidpp_battery_0", MOUSE)]));
        // Nor does one that charges stand for the computer's charger.
        let charging: Facts = &[("type", "USB"), ("scope", "Device"), ("online", "1")];
        assert!(answer(&[("AC", UNPLUGGED), ("BAT0", DRAINING), ("pad", charging), ("hidpp_battery_0", MOUSE)]));
        // The computer's own battery may say so, or say nothing.
        assert!(answer(&[("BAT0", &[("type", "Battery"), ("scope", "System"), ("status", "Discharging")])]));
    }

    #[test]
    fn a_desktop_or_an_unreadable_state_is_not_on_battery() {
        assert!(!discharging(Path::new("/nonexistent/power_supply")));
        assert!(!answer(&[]));
        assert!(!answer(&[("AC", PLUGGED)]));
        assert!(!answer(&[("ups", &[("type", "UPS"), ("status", "Discharging")])]));
        assert!(!answer(&[("BAT0", &[])]));
        assert!(!answer(&[("BAT0", &[("type", "Battery")])]));
        assert!(!answer(&[("BAT0", &[("type", "Battery"), ("status", "Unknown")])]));
        let binary = supplies(&[("BAT0", &[("type", "Battery")])]);
        fs::write(binary.0.join("BAT0/status"), [0xff, 0xfe]).unwrap();
        assert!(!discharging(&binary.0));
    }
}
