# Klipper fan curve

Adds a `[fan_curve]` section to Klipper, so a fan can follow a temperature curve.
It is meant for electronics bay fans and uses temperature sensors Klipper already has.

![The fan curve editor, with two fans on one curve](images/editor-dark.png)

Set it up in the browser with the included editor, which works alongside Mainsail and Fluidd:
pick the sensors, enter the fan's pin or pins, and drag points on the curve. Or write the
config yourself:

```ini
[fan_curve electronics_bay]
pin: PA8
sensors: mcu_temp, host_temp
curve:
  40: 30%
  50: 45%
  60: 70%
  70: 100%
```

## Do you need this?

There are other ways to get a fan curve, and one of them may suit you better:

- **Kalico** has one built in: use `control: curve` in a
  [`[temperature_fan]`](https://docs.kalico.gg/Config_Reference.html#temperature_fan) section.
  Each fan follows one sensor.
- **Klipper v0.13 and newer** can do it with a
  [display template](https://klipper.discourse.group/t/display-template-for-fan-control/20375).
  There is nothing to install, but it takes about 40 lines of config.

This module gives you an editor in the browser, a short config, several sensors per fan, curve changes from the console,
and full speed when a sensor has no reading. It is written for current Klipper, v0.12 and
earlier, and Kalico.

## Install

1. Connect to the printer's host (such as the Raspberry Pi) over SSH and run:

   ```bash
   cd ~
   git clone https://github.com/SavidDanders/Klipper-Fan-Curve.git
   bash ~/Klipper-Fan-Curve/install.sh
   ```

   That is all you need SSH for during setup. If your folders are not in the usual places, see
   [other folders](#other-folders).

2. In Mainsail or Fluidd, add this line near the top of `printer.cfg`:

   ```ini
   [include fan_curve.cfg]
   ```

3. Reload Mainsail and click **Fan curves** in the sidebar. In Fluidd, open
   `http://<your printer>/fan_curve/`. Set up your fans in the [editor](#the-editor) and save.
   When the printer is not printing, restart Klipper from the power menu. The fan then shows in
   Mainsail and Fluidd as a read-only fan.

   A pin can only be used once. If a fan already has a section, such as `[controller_fan]`,
   leave it until you have chosen the pin in the editor. The editor then tells you what to
   delete, so the fan is never left without a section.

**What the installer changes in your config folder:**

- `fan_curve.cfg`: added once, and never overwritten. If you already have a file with this name,
  it is kept, and the editor adds its groups at the end of it.
- `moonraker.conf`: gets a `[update_manager fan_curve]` section for updates, and the line
  `persistent_files: fan_curve` under `[update_manager mainsail]` and `[update_manager fluidd]`,
  so that updating those doesn't remove the editor. The installer then restarts Moonraker.
- `.theme/navi.json`: gets the link in Mainsail's sidebar. Links already there are kept.

It never changes `printer.cfg` or any other config file. The editor only changes `fan_curve.cfg`.

## Update

When there is a new version, **fan_curve** shows an update in Mainsail or Fluidd, next to Klipper
and Moonraker. Click **Update**. Klipper restarts by itself afterwards, so do this when the printer
is not printing. If the editor looks unchanged, reload it with Ctrl+F5.

You can also update over SSH. Restart the Klipper service from the power menu afterwards, because a
`RESTART` from the console does not load the new version.

```bash
cd ~/Klipper-Fan-Curve
git pull
```

If the editor page is gone after a Mainsail or Fluidd update, or a reinstalled Klipper reports that
`fan_curve` is not a valid config section, run `bash ~/Klipper-Fan-Curve/install.sh` again.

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

If you already deleted the folder, do step 1, and then remove the rest by hand:

```bash
rm -f ~/klipper/klippy/extras/fan_curve.py
rm -rf ~/mainsail/fan_curve ~/fluidd/fan_curve
```

In `moonraker.conf`, delete the `[update_manager fan_curve]` section and `persistent_files:
fan_curve`. In `.theme/navi.json`, delete the "Fan curves" entry, or the whole file if it is the
only one. Then restart Moonraker and Klipper.

### Other folders

The installer looks for Klipper in `~/klipper` and for config files in `~/printer_data/config`,
`~/printer_*_data/config` and `~/klipper_config`. If yours are somewhere else, name them, and do
the same when you uninstall:

```bash
bash ~/Klipper-Fan-Curve/install.sh -k <klipper folder> -c <config folder>
bash ~/Klipper-Fan-Curve/install.sh -k <klipper folder> -c <config folder> -u
```

## The editor

Click **Fan curves** in Mainsail's sidebar, or open `http://<your printer>/fan_curve/`.

- **Groups:** a group is one or more fans that share a curve. Add as many groups as you like.
  Double-click a group's button to rename it.
- **Points:** drag them, click an empty spot to add one, double-click one to delete it, or type
  exact values in the table. One point is enough, and there is no upper limit.
- **Sensors:** tick one or more. The hottest one sets the speed.
- **Fans:** each fan has its own settings, named as in the config file. Only `pin` is required.
  Double-click a fan's name to rename it. Mainsail and Fluidd show the new name too.
  The icon beside the name turns while the fan runs, faster at higher speeds. Without a
  `tachometer_pin` it follows the speed Klipper sets, so it can't show a stuck fan.
  Fans in a group can be on different boards: put the board's name first, such as
  `toolhead:gpio5` for a pin on `[mcu toolhead]`. If another section already uses a pin, the
  editor tells you which one and in which file. See [3-pin and 4-pin fans](#3-pin-and-4-pin-fans)
  for the other settings.

Saving a changed curve takes effect at once, even during a print. For other changes the editor
tells you to restart Klipper. Do that from the power menu in Mainsail or Fluidd when the printer
is not printing.

Everything is saved in `fan_curve.cfg`, next to `printer.cfg`. New groups go at the end, below a
line that says `FAN CURVE EDITOR`. Change those in the editor, and write anything of your own
above that line. The editor leaves your comments and other sections as they are.

The editor uses the colors and the light or dark mode you picked in Mainsail or Fluidd.

![The editor in light mode](images/editor-light.png)

### Where it appears

- **Mainsail sidebar:** the installer adds the link. Mainsail 2.20.0 and newer open the editor
  inside Mainsail, and older versions open it in a new tab. Inside Mainsail, unsaved changes are
  kept while you visit its other pages, until you close the browser tab. Fluidd does not support
  sidebar links.
- **Dashboard:** in Fluidd or a recent Mainsail, add a webcam, choose the iframe or web page
  type, and enter `/fan_curve/` as the stream URL. A tall aspect ratio such as `3:4` fits best.

The editor does not support Moonraker logins. It works from devices listed in
`trusted_clients`, which normally covers your home network.

## Set up by hand

`fan_curve.cfg` has a commented example in it. Edit the file, delete or comment out any section
that already uses the same pin, and restart Klipper. You can still use the editor on the same
file later.

To add more fans to a group, give each its own section with the group's name and one more word:

```ini
[fan_curve electronics_bay fan_2]
name: exhaust            # optional, shown in Mainsail and Fluidd
pin: PC6
```

These follow the group's sensors and curve, and take only the fan's own settings.

## 3-pin and 4-pin fans

| Fan | Speed | RPM |
| --- | --- | --- |
| 2-pin | Yes | No |
| 3-pin | Yes, the same way as a 2-pin fan | Yes, but it is often wrong below 100%, because the fan's power is switched on and off to slow it down |
| 4-pin | Yes, through its own speed (PWM) wire | Yes |

These settings belong to each fan. A 4-pin fan usually needs all of them, and a 3-pin fan only
`pin` and `tachometer_pin`:

```ini
[fan_curve electronics_bay]
pin: PB1                 # the speed (PWM) wire
cycle_time: 0.00004      # 25 kHz, the standard for 4-pin fans
hardware_pwm: True
tachometer_pin: ^PB0     # the RPM wire
sensors: mcu_temp
```

- **RPM wire:** `^` turns on the pull-up most fans need. The editor adds it. The RPM pin must be
  an input your board has free, and must be safe for the voltage on the wire.
- **Speed wire on a normal fan port:** these usually pull the wire low to switch on, so put `!` in
  front of the pin. Without it, the fan slows down as it gets hotter. Always check that the fan
  speeds up with temperature.
- **Hardware PWM:** not every pin has it. If Klipper reports an invalid PWM pin, use another pin,
  or leave out both `hardware_pwm` and `cycle_time`. Some 4-pin fans accept that slower signal.
- **Wrong RPM on a 4-pin fan:** set `tachometer_ppr` to the pulses per turn from the fan's
  datasheet. The default is 2.

### Stalled fans

With a `tachometer_pin` set, you get a warning in the console and the editor when a fan should be
spinning but reads 0 RPM for 5 seconds. It does not stop the print or change the fan's speed.
On a 3-pin fan below 100%, a stopped fan can go unnoticed, because switching its power can look
like RPM pulses. Macros can check `printer["fan_curve electronics_bay"].stalled`, or
`printer["fan_curve electronics_bay fan_2"].stalled` for a second fan.

## Tune from the console

Type these in the Klipper console:

| Command | What it does |
| --- | --- |
| `FAN_CURVE FAN=electronics_bay` | Shows each fan's speed and RPM, each sensor's temperature and the curve |
| `FAN_CURVE FAN=electronics_bay CURVE="40: 30%, 65: 100%"` | Tries a new curve until Klipper restarts, and prints the line to put in `fan_curve.cfg` |

To find the slowest speed your fan runs at, try a flat curve such as `CURVE="0: 25%"` and
lower it until the fan stalls. Speeds under `min_speed` are refused, so lower that first if
you need to go below 20%.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `pin` | required | The fan's pin |
| `name` | from the section | What Mainsail, Fluidd and warnings call the fan. No spaces |
| `sensors` | required | One or more sensors, separated by commas. The hottest one is used |
| `curve` | `40: 30%, 50: 45%, 60: 70%, 70: 100%` | `temperature: speed` points, one per line (indented) or separated by commas. Temperatures are 0 to 150, [unless you change that](#temperature-limits). Speeds are `30%` or `0.3` |
| `min_speed` | `0.2` | The slowest speed the fan reliably spins at. The fan is either off or at least this fast |
| `hysteresis` | `2` | How many degrees it must cool before the fan slows down, up to 20 |

Klipper's usual fan settings also work: `max_power`, `kick_start_time`, `cycle_time`,
`hardware_pwm`, `enable_pin`, `tachometer_pin` and so on.

`sensors` takes the name of any `[temperature_sensor]`. It also takes other Klipper objects
that report a temperature, using their full name, such as `heater_bed` or `tmc2240 stepper_x`.

Between points, the speed changes in a straight line. Below the first point it stays at the
first speed, and above the last point it stays at the last.

### Temperature limits

Curve points must be 0 to 150 °C, which catches typing mistakes. To allow other temperatures,
add a `[fan_curve]` section without a name and restart Klipper:

```ini
[fan_curve]
min_temp: -20
max_temp: 300
```

Either line can be left out. `fan_curve.cfg` has these lines ready to switch on. They apply to
every fan curve, and the editor uses the same limits.

## Good to know

- **Stepper drivers:** the board and Pi sensors do not measure driver temperature. Drivers can
  get hot while both sensors still read cool, so be careful with a curve that starts at 0%.
  A thermistor in the bay, or TMC2240 drivers listed as sensors, makes that safer.
- **Fan at full speed:** this happens when a sensor has no reading (`klippy.log` says which),
  and when Klipper shuts down on an error. TMC drivers have no reading while their motor is
  off. They are skipped then, as long as another sensor is listed.
- **Frozen sensors:** Klipper does not reveal when a `temperature_host` sensor stops updating,
  so the fan would hold its last speed.
- **Two-wire fans** work if their pin supports PWM. A fan wired to constant power
  can't be controlled.
- **Board temperature:** `temperature_mcu` is not available on every board. AVR boards, such as
  the ATmega2560, don't have it.
- **Load on the printer's host:** next to nothing. Once a second, the module reads the sensors and
  looks up one speed, and it only sends a command to the fan when the speed changes. The editor runs
  in your browser. While you have it open, it asks for the current readings every 2 seconds, which
  took Klipper about 4 ms each time on a Raspberry Pi. In a hidden browser tab it asks for nothing.

## Tested on

A Voron Switchwire with a Raspberry Pi, Klipper v0.12.0-463, Moonraker v0.11.0 and Mainsail 2.20.0.

Fluidd and fans with a `tachometer_pin` have only been tested with a simulated printer so far. If
something doesn't work, please
[open an issue](https://github.com/SavidDanders/Klipper-Fan-Curve/issues).

## Tests

```bash
python -m unittest discover tests
```

These use stand-ins for Klipper, for both current versions and v0.12 and earlier.

To try the editor without a printer, run `python tests/mock_printer.py` and open
`http://127.0.0.1:7126/fan_curve/`. The editor's own tests are then at
`http://127.0.0.1:7126/tests/gui_test.html`.

## License

GPLv3, the same as Klipper. See [LICENSE](LICENSE).
The icons in the editor are [Material Design Icons](https://pictogrammers.com/library/mdi/),
under the Apache License 2.0.
