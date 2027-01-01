# Fan curve details

[Back to the README](../README.md)

- [Settings](#settings)
- [3-pin and 4-pin fans](#3-pin-and-4-pin-fans)
- [Set up by hand](#set-up-by-hand)
- [Tune from the console](#tune-from-the-console)
- [More about the editor](#more-about-the-editor)
- [Good to know](#good-to-know)
- [Installing and updating](#installing-and-updating)
- [Other ways to get a fan curve](#other-ways-to-get-a-fan-curve)
- [Tests](#tests)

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

## Set up by hand

`fan_curve.cfg` has a commented example in it. Edit the file, delete or comment out any section
that already uses the same pin, and restart Klipper. You can still use the editor on the same
file later.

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

To add more fans to a group, give each its own section with the group's name and one more word:

```ini
[fan_curve electronics_bay fan_2]
name: exhaust            # optional, shown in Mainsail and Fluidd
pin: PC6
```

These follow the group's sensors and curve, and take only the fan's own settings.

## Tune from the console

Type these in the Klipper console:

| Command | What it does |
| --- | --- |
| `FAN_CURVE FAN=electronics_bay` | Shows each fan's speed and RPM, each sensor's temperature and the curve |
| `FAN_CURVE FAN=electronics_bay CURVE="40: 30%, 65: 100%"` | Tries a new curve until Klipper restarts, and prints the line to put in `fan_curve.cfg` |

To find the slowest speed your fan runs at, try a flat curve such as `CURVE="0: 25%"` and
lower it until the fan stalls. Speeds under `min_speed` are refused, so lower that first if
you need to go below 20%.

## More about the editor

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
  editor tells you which one and in which file. Pins listed in `[duplicate_pin_override]` can be
  shared. See [3-pin and 4-pin fans](#3-pin-and-4-pin-fans)
  for the other settings.

Saving a changed curve takes effect at once, even during a print. For other changes the editor
tells you to restart Klipper. Do that from the power menu in Mainsail or Fluidd when the printer
is not printing.

Everything is saved in `fan_curve.cfg`, next to `printer.cfg`. New groups go at the end, below a
line that says `FAN CURVE EDITOR`. Change those in the editor, and write anything of your own
above that line. The editor leaves your comments and other sections as they are.

### Where it appears

- **Mainsail sidebar:** the installer adds the link. Mainsail 2.20.0 and newer open the editor
  inside Mainsail, and older versions open it in a new tab. Inside Mainsail, unsaved changes are
  kept while you visit its other pages, until you close the browser tab. Fluidd does not support
  sidebar links.
- **Dashboard:** in Fluidd or a recent Mainsail, add a webcam, choose the iframe or web page
  type, and enter `/fan_curve/` as the stream URL. A tall aspect ratio such as `3:4` fits best.

The editor does not support Moonraker logins. It works from devices listed in
`trusted_clients`, which normally covers your home network.

## Good to know

- **Stepper drivers:** the board and Pi sensors do not measure driver temperature. Drivers can
  get hot while both sensors still read cool, so be careful with a curve that starts at 0%.
  A thermistor in the bay, or TMC2240 drivers listed as sensors, makes that safer.
- **Fan at full speed:** this happens when a sensor has no reading (`klippy.log` says which),
  and when Klipper shuts down on an error. TMC drivers have no reading while their motor is
  off. They are skipped then, as long as another sensor is listed.
- **Failed sensors:** if the Pi sensor or an I²C sensor such as a BME280 can't be read, the fan goes
  to full speed until you restart Klipper. A reading that hangs without an error can't be noticed.
  The fan would then hold its last speed.
- **Two-wire fans** work if their pin supports PWM. A fan wired to constant power
  can't be controlled.
- **Board temperature:** `temperature_mcu` is not available on every board. AVR boards, such as
  the ATmega2560, don't have it.
- **Load on the printer's host:** next to nothing. Once a second, the module reads the sensors and
  looks up one speed, and it only sends a command to the fan when the speed changes. The editor runs
  in your browser. While you have it open, it asks for the current readings every 2 seconds, which
  took Klipper about 4 ms each time on a Raspberry Pi. In a hidden browser tab it asks for nothing.

## Installing and updating

### What the installer changes

In your config folder:

- `fan_curve.cfg`: added once, and never overwritten. If you already have a file with this name,
  it is kept, and the editor adds its groups at the end of it.
- `moonraker.conf`: gets a `[update_manager fan_curve]` section for updates. Its line
  `channel: stable` means you only see numbered releases. Change it to `dev` to get every change on
  GitHub. It also gets the line
  `persistent_files: fan_curve` under `[update_manager mainsail]` and `[update_manager fluidd]`,
  so that updating those doesn't remove the editor. The installer then restarts Moonraker.
- `.theme/navi.json`: gets the link in Mainsail's sidebar. Links already there are kept.

It never changes `printer.cfg` or any other config file. The editor only changes `fan_curve.cfg`.

### Other folders

The installer looks for Klipper in `~/klipper` and for config files in `~/printer_data/config`,
`~/printer_*_data/config` and `~/klipper_config`. If yours are somewhere else, name them, and do
the same when you uninstall:

```bash
bash ~/Klipper-Fan-Curve/install.sh -k <klipper folder> -c <config folder>
bash ~/Klipper-Fan-Curve/install.sh -k <klipper folder> -c <config folder> -u
```

### Update problems

- If the editor looks unchanged, reload it with Ctrl+F5.
- If the editor page is gone after a Mainsail or Fluidd update, or a reinstalled Klipper reports that
  `fan_curve` is not a valid config section, run this again:

  ```bash
  bash ~/Klipper-Fan-Curve/install.sh
  ```

You can also update over SSH. Restart the Klipper service from the power menu afterwards, because a
`RESTART` from the console does not load the new version.

```bash
cd ~/Klipper-Fan-Curve
git pull
```

### Removing it by hand

If you deleted the downloaded folder before running `install.sh -u`, first do step 1 of
[Uninstall](../README.md#uninstall). Then remove the rest over SSH:

```bash
rm -f ~/klipper/klippy/extras/fan_curve.py
rm -rf ~/mainsail/fan_curve ~/fluidd/fan_curve
```

In `moonraker.conf`, delete the `[update_manager fan_curve]` section and `persistent_files:
fan_curve`. In `.theme/navi.json`, delete the "Fan curves" entry, or the whole file if it is the
only one. Then restart Moonraker and Klipper.

## Other ways to get a fan curve

One of these may suit you better:

- **Kalico** has one built in: use `control: curve` in a
  [`[temperature_fan]`](https://docs.kalico.gg/Config_Reference.html#temperature_fan) section.
  Each fan follows one sensor.
- **Klipper v0.13 and newer** can do it with a
  [display template](https://klipper.discourse.group/t/display-template-for-fan-control/20375).
  There is nothing to install, but it takes about 40 lines of config.

This module is written for current Klipper, v0.12 and earlier, and Kalico.

## Tests

```bash
python -m unittest discover tests
```

These use stand-ins for Klipper, for both current versions and v0.12 and earlier.

To try the editor without a printer, run `python tests/mock_printer.py` and open
`http://127.0.0.1:7126/fan_curve/`. The editor's own tests are then at
`http://127.0.0.1:7126/tests/gui_test.html`.
