# Klipper fan curve

Lets a fan follow a temperature curve in Klipper. It is meant for electronics bay fans, uses the
temperature sensors Klipper already has, and comes with an editor for Mainsail and Fluidd.

![The fan curve editor, with two fans on one curve](images/editor-dark.png)

- Set the curve by dragging points, with as many points as you like
- Follow one sensor or the hottest of several
- Run several fans on one curve, also from different boards
- Supports 2-pin, 3-pin and 4-pin fans, with a warning when a fan with an RPM wire stops
- Runs the fan at full speed when a sensor has no reading

**More information:** [settings, 3-pin and 4-pin fans, console commands and help](docs/details.md)

## Install

1. Connect to the printer's host (such as the Raspberry Pi) over SSH and run:

   ```bash
   cd ~
   git clone https://github.com/SavidDanders/Klipper-Fan-Curve.git
   bash ~/Klipper-Fan-Curve/install.sh
   ```

   If Klipper is not in `~/klipper`, see [other folders](docs/details.md#other-folders).

2. In Mainsail or Fluidd, add this line near the top of `printer.cfg`:

   ```ini
   [include fan_curve.cfg]
   ```

3. Reload Mainsail and click **Fan curves** in the sidebar. In Fluidd, open
   `http://<your printer>/fan_curve/`.

4. Add a group, enter the fan's pin, tick the sensors, set the curve and click **Save**. If another
   section already uses the pin, the editor tells you what to delete. Leave that section alone until
   then, so the fan keeps running.

5. When the printer is not printing, restart Klipper from the power menu, and check that the fan
   spins.

The installer never changes `printer.cfg`. It adds `fan_curve.cfg`, a link in Mainsail's sidebar, and
updates in `moonraker.conf`. See [what the installer changes](docs/details.md#what-the-installer-changes).

## The editor

- **Add** a point by clicking an empty spot on the graph, and **delete** one by double-clicking it.
- **Rename** a group or fan by double-clicking its name.
- **Try** uses the curve until Klipper restarts, without saving it.
- **Save** applies a changed curve at once, even during a print. For other changes, the editor tells
  you to restart Klipper.

It uses the colors and the light or dark mode you picked in Mainsail or Fluidd.

![The editor in light mode](images/editor-light.png)

**Be careful with a curve that starts at 0%.** The board and Pi sensors don't measure the stepper
drivers, which can get hot while both sensors still read cool.

## Update

When there is a new version, **fan_curve** shows an update in Mainsail or Fluidd, next to Klipper and
Moonraker. Click **Update** when the printer is not printing, because Klipper restarts afterwards.

If something looks wrong after an update, see [update problems](docs/details.md#update-problems).

## Uninstall

Do this when the printer is not printing. Follow the order, because Klipper can't start with fan
curves in its config after the module is gone.

1. In `printer.cfg`, delete this line, and any `[fan_curve]` sections you added there yourself:

   ```ini
   [include fan_curve.cfg]
   ```

   If you put a `#` before the lines of an old fan section during setup, remove those now.
   Without a section, the fan stays off.

   If `fan_curve.cfg` also holds other settings of yours, keep the line. Delete all groups in the
   editor and save instead.

2. Over SSH, remove the module, the editor, the sidebar link and the lines in `moonraker.conf`.
   Then delete the downloaded folder:

   ```bash
   bash ~/Klipper-Fan-Curve/install.sh -u
   rm -rf ~/Klipper-Fan-Curve
   ```

3. If you deleted the line in step 1, you can now delete `fan_curve.cfg` in Mainsail or Fluidd. It
   holds your curves, so download a copy first if you may want them again.

4. Restart Klipper from the power menu.

If you already deleted the folder, see [removing it by hand](docs/details.md#removing-it-by-hand).

## ⚠️ Tested on

A Voron Switchwire with a Raspberry Pi, Klipper v0.12.0-463, Moonraker v0.11.0 and Mainsail 2.20.0.

Fluidd and fans with a `tachometer_pin` have only been tested with a simulated printer so far. If
something doesn't work, please
[open an issue](https://github.com/SavidDanders/Klipper-Fan-Curve/issues).

**Disclaimer:** use this plugin at your own risk. It controls cooling fans, so check that yours work
as expected before you leave the printer unattended. It comes without any warranty, and the author is
not liable for any damage or other issues it may cause. See sections 15 and 16 of the
[license](LICENSE).

## License

GPLv3, the same as Klipper. See [LICENSE](LICENSE).
The icons in the editor are [Material Design Icons](https://pictogrammers.com/library/mdi/),
under the Apache License 2.0.
