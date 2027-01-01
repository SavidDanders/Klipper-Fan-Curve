# Tests for fan_curve.py using small stand-ins for Klipper's own objects.
#
# Run from the project folder with: python -m unittest discover tests
import configparser, importlib.util, json, os, re, sys, types, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
MODULE = os.path.join(HERE, '..', 'fan_curve.py')

class FanBase:
    def __init__(self, config, default_shutdown_speed=0.):
        self.shutdown_speed = default_shutdown_speed
        self.pin = config.get('pin')
        self.speed = 0.
        self.rpm = None
        self.calls = []
    def get_mcu(self):
        return self
    def estimated_print_time(self, eventtime):
        return eventtime + 1000.
    def get_status(self, eventtime):
        return {'speed': self.speed, 'rpm': self.rpm}

class ModernFan(FanBase):
    def set_speed(self, value, print_time=None):
        self.speed = value
        self.calls.append((value, print_time))

class LegacyFan(FanBase):
    def set_speed(self, print_time, value):
        self.speed = value
        self.calls.append((value, print_time))

# fan_curve.py does "from . import fan", so load it into a fake package
def load_module(fan_class):
    pkg = types.ModuleType('extras')
    pkg.__path__ = []
    pkg.fan = types.ModuleType('extras.fan')
    pkg.fan.Fan = fan_class
    sys.modules['extras'] = pkg
    sys.modules['extras.fan'] = pkg.fan
    spec = importlib.util.spec_from_file_location('extras.fan_curve', MODULE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

REQUIRED = object()

class Config:
    error = configparser.Error
    def __init__(self, printer, parser, section):
        self.printer, self.parser, self.section = printer, parser, section
    def get_printer(self):
        return self.printer
    def get_name(self):
        return self.section
    def has_section(self, name):
        return self.parser.has_section(name)
    def getsection(self, name):
        return Config(self.printer, self.parser, name)
    def get(self, option, default=REQUIRED):
        if not self.parser.has_option(self.section, option):
            if default is REQUIRED:
                raise self.error("Option '%s' must be specified" % (option,))
            return default
        return self.parser.get(self.section, option)
    def getfloat(self, option, default=REQUIRED, minval=None, maxval=None,
                 above=None):
        value = float(self.get(option, default))
        if ((minval is not None and value < minval)
            or (maxval is not None and value > maxval)
            or (above is not None and value <= above)):
            raise self.error("Option '%s' out of range" % (option,))
        return value
    def getlist(self, option):
        return tuple([p.strip() for p in self.get(option).split(',')])

class CommandError(Exception):
    pass

class GCmd:
    error = CommandError
    def __init__(self, **params):
        self.params, self.output = params, ""
    def get(self, name, default=None):
        return self.params.get(name, default)
    def respond_info(self, msg):
        self.output += msg

class Sensor:
    def __init__(self, temp):
        self.temp = temp
    def get_status(self, eventtime):
        return {'temperature': self.temp}

class Printer:
    config_error = configparser.Error
    def __init__(self):
        self.objects, self.events, self.commands = {'gcode': self}, {}, {}
        self.now, self.timer = 0., None
        self.console = []
    def add_object(self, name, obj):
        self.objects[name] = obj
    def lookup_object(self, name, *default):
        return self.objects.get(name, *default)
    def lookup_objects(self, module):
        return [(name, obj) for name, obj in self.objects.items()
                if (name + ' ').startswith(module + ' ')]
    def register_event_handler(self, event, cb):
        self.events.setdefault(event, []).append(cb)
    def send_event(self, event):
        for cb in self.events.get(event, []):
            cb()
    def respond_info(self, msg):
        self.console.append(msg)
    def register_mux_command(self, cmd, key, value, func, desc=None):
        self.commands[(cmd, key, value)] = func
    def get_reactor(self):
        return self
    def monotonic(self):
        return self.now
    def register_timer(self, cb, waketime):
        self.timer, self.now = cb, waketime
    def tick(self):
        self.now = self.timer(self.now)

BASE = """
[fan_curve bay]
pin: PA8
sensors: mcu_temp, host_temp
curve: 40: 30%, 60: 100%
"""

class FanCurveTest(unittest.TestCase):
    fan_class = ModernFan
    def make(self, text=BASE, mcu=25., host=25., extra=None):
        # Same parser settings as Klipper
        parser = configparser.RawConfigParser(
            strict=False, inline_comment_prefixes=(';', '#'))
        parser.read_string(text)
        self.printer = Printer()
        self.mcu, self.host = Sensor(mcu), Sensor(host)
        self.printer.objects['temperature_sensor mcu_temp'] = self.mcu
        self.printer.objects['temperature_sensor host_temp'] = self.host
        self.printer.objects.update(extra or {})
        mod = load_module(self.fan_class)
        for section in parser.sections():
            if section.startswith('fan_curve '):
                self.printer.add_object(section, mod.load_config_prefix(
                    Config(self.printer, parser, section)))
        self.fc = self.printer.objects['fan_curve bay']
        self.printer.send_event('klippy:connect')
        self.printer.send_event('klippy:ready')
        return self.fc
    def speed_at(self, temp):
        self.mcu.temp = temp
        self.printer.tick()
        return self.fc.fans[0].fan.speed
    def command(self, **params):
        gcmd = GCmd(**params)
        self.printer.commands[('FAN_CURVE', 'FAN', 'bay')](gcmd)
        return gcmd.output

    # Curve
    def test_default_curve(self):
        self.make("[fan_curve bay]\npin: PA8\nsensors: mcu_temp\n")
        for temp, speed in [(20., .3), (40., .3), (45., .38), (50., .45),
                            (60., .7), (70., 1.), (90., 1.)]:
            self.assertAlmostEqual(self.speed_at(temp), speed)
    def test_editor_has_the_same_default_curve(self):
        self.make("[fan_curve bay]\npin: PA8\nsensors: mcu_temp\n")
        with open(os.path.join(HERE, '..', 'gui', 'config.js'),
                  encoding='utf-8') as f:
            curve = re.search(r'DEFAULT_CURVE = (.*)', f.read()).group(1)
        self.assertEqual([tuple(p) for p in json.loads(curve)], self.fc.curve)
    def test_curve_goes_up_between_points(self):
        self.make()
        for temp, speed in [(20., .3), (40., .3), (50., .65), (60., 1.),
                            (90., 1.)]:
            self.assertEqual(self.speed_at(temp), speed)
    def test_multiline_curve_and_both_speed_styles(self):
        self.make(BASE + "curve:\n  60: 1.0  # flat out\n  35: 0\n  45: 40%\n")
        self.assertEqual(self.fc.curve, [(35., 0.), (45., .4), (60., 1.)])
    def test_hottest_sensor_wins(self):
        self.make(host=60.)
        self.assertEqual(self.speed_at(20.), 1.)
    def test_low_speeds_are_raised_to_min_speed(self):
        self.make(BASE + "curve: 35: 0, 45: 40%\n")
        self.assertEqual(self.speed_at(35.), 0.)
        self.assertEqual(self.speed_at(36.), .2)
    def test_bad_curves_are_rejected(self):
        for curve, msg in [("40", "expected"), ("x: 30%", "expected"),
                           ("40: 30", "must be 0%"), ("40: fast", "can't read"),
                           ("40: 30%, 40: 50%", "more than once"),
                           ("40: 50%, 60: 30%", "slow down"),
                           ("40: 10%", "below min_speed"),
                           ("-40: 30%", "must be 0 to 150"),
                           ("40: 30%, 10000: 100%", "must be 0 to 150"),
                           ("nan: 30%", "expected"), ("40: nan", "must be"),
                           (",", "at least one")]:
            with self.assertRaisesRegex(configparser.Error, msg):
                self.make(BASE + "curve: " + curve + "\n")

    def test_limits_can_be_changed(self):
        wide = BASE + "curve: -40: 30%, 300: 100%\n"
        self.make(wide + "[fan_curve]\nmin_temp: -50\nmax_temp: 300\n")
        self.assertEqual(self.speed_at(130.), .65)
        self.command(CURVE="-50: 30%, 250: 100%")
        with self.assertRaisesRegex(CommandError, "must be -50 to 300"):
            self.command(CURVE="40: 30%, 301: 100%")
        # Changing one limit leaves the other alone
        with self.assertRaisesRegex(configparser.Error, "must be 0 to 300"):
            self.make(wide + "[fan_curve]\nmax_temp: 300\n")
    def test_limits_must_make_sense(self):
        with self.assertRaisesRegex(configparser.Error, "max_temp"):
            self.make(BASE + "[fan_curve]\nmin_temp: 50\nmax_temp: 40\n")

    # Hysteresis
    def test_slows_down_only_after_hysteresis(self):
        self.make()
        self.assertEqual(self.speed_at(50.), .65)
        self.assertEqual(self.speed_at(48.5), .65)
        self.assertLess(self.speed_at(46.), .65)
        self.assertGreater(self.speed_at(55.), .65)
    def test_no_updates_while_temperature_is_steady(self):
        self.make()
        for temp in (50., 49., 50., 48.5, 49.5):
            self.speed_at(temp)
        self.assertEqual(len(self.fc.fans[0].fan.calls), 1)

    # Failures
    def test_missing_reading_runs_full_speed_then_recovers(self):
        self.make()
        for bad in (0., float('nan')):
            with self.assertLogs(level='WARNING'):
                self.assertEqual(self.speed_at(bad), 1.)
            self.assertEqual(self.speed_at(30.), .3)
    def test_failed_sensor_behind_a_section_is_noticed(self):
        # [temperature_sensor] keeps its last value when reading fails
        section = Sensor(45.)
        section.sensor = Sensor(45.)
        self.make("[fan_curve bay]\npin: PA8\nsensors: pi\n",
                  extra={'temperature_sensor pi': section})
        self.printer.tick()
        self.assertAlmostEqual(self.fc.fans[0].fan.speed, .38)
        section.sensor.temp = 0.
        with self.assertLogs(level='WARNING'):
            self.printer.tick()
        self.assertEqual(self.fc.fans[0].fan.speed, 1.)
    def test_thermistor_is_read_from_its_section(self):
        # Thermistors have no status of their own
        section = Sensor(45.)
        section.sensor = object()
        self.make("[fan_curve bay]\npin: PA8\nsensors: bay_temp\n",
                  extra={'temperature_sensor bay_temp': section})
        self.printer.tick()
        self.assertAlmostEqual(self.fc.fans[0].fan.speed, .38)
    def test_idle_tmc_driver_is_ignored(self):
        self.make(BASE.replace('host_temp', 'tmc2240 stepper_x'),
                  extra={'tmc2240 stepper_x': Sensor(None)})
        self.assertEqual(self.speed_at(30.), .3)
    def test_full_speed_when_only_sensor_is_an_idle_driver(self):
        self.make(BASE.replace('mcu_temp, host_temp', 'tmc2240 stepper_x'),
                  extra={'tmc2240 stepper_x': Sensor(None)})
        self.printer.tick()
        self.assertEqual(self.fc.fans[0].fan.speed, 1.)
    def test_full_speed_on_klipper_shutdown(self):
        self.assertEqual(self.make().fans[0].fan.shutdown_speed, 1.)

    # Config mistakes
    def test_unknown_sensor(self):
        with self.assertRaisesRegex(configparser.Error, "'typo' not found"):
            self.make(BASE.replace('host_temp', 'typo'))
    def test_object_without_temperature(self):
        with self.assertRaisesRegex(configparser.Error, "does not report"):
            self.make(BASE.replace('host_temp', 'gcode'))
    def test_name_clash_with_heater_fan(self):
        with self.assertRaisesRegex(configparser.Error, "can't share a name"):
            self.make(BASE + "[heater_fan bay]\npin: PA9\n")
    def test_section_without_name(self):
        parser = configparser.RawConfigParser()
        parser.read_string("[fan_curve]\npin: PA8\n")
        with self.assertRaisesRegex(configparser.Error, "needs a name"):
            load_module(ModernFan).load_config(
                Config(None, parser, 'fan_curve'))

    # Command and status
    def test_try_new_curve_live(self):
        self.make()
        self.assertEqual(self.speed_at(50.), .65)
        output = self.command(CURVE="50: 40%, 70: 100%")
        self.assertIn("curve: 50: 40%, 70: 100%", output)
        self.assertEqual(self.speed_at(50.), .4)
    def test_bad_live_curve_keeps_the_old_one(self):
        self.make()
        with self.assertRaises(CommandError):
            self.command(CURVE="50: 400%")
        self.assertEqual(self.speed_at(50.), .65)
    def test_status_report(self):
        self.make()
        self.speed_at(50.)
        output = self.command()
        for text in ("65%", "mcu_temp: 50.0 C", "40: 30%, 60: 100%"):
            self.assertIn(text, output)
    def test_status_for_macros_and_web_interface(self):
        self.make()
        self.speed_at(50.)
        self.assertEqual(self.fc.get_status(0.)['temperature'], 50.)
        shown = self.printer.objects['heater_fan bay'].get_status(0.)
        self.assertEqual(shown, {'speed': .65, 'rpm': None})

    def ticks(self, count, rpm):
        self.fc.fans[0].fan.rpm = rpm
        for i in range(count):
            self.printer.tick()
        return self.fc.fans[0].stalled
    def test_stalled_fan_warns_once(self):
        self.make()
        self.speed_at(50.)
        self.assertFalse(self.ticks(4, 0.))
        self.assertTrue(self.ticks(20, 0.))
        self.assertEqual(len(self.printer.console), 1)
        self.assertIn("WARNING: fan 'bay'", self.printer.console[0])
        self.assertIn("NOT SPINNING", self.command())
        self.assertTrue(self.fc.get_status(0.)['stalled'])
        self.assertFalse(self.ticks(1, 900.))
        self.assertIn("spinning again", self.printer.console[1])
    def test_slow_start_is_not_a_stall(self):
        self.make()
        self.speed_at(50.)
        for i in range(5):
            self.ticks(4, 0.)
            self.ticks(1, 900.)
        self.assertEqual(self.printer.console, [])
    def test_stopped_fan_is_not_a_stall(self):
        self.make(BASE + "curve: 40: 0%, 60: 100%\n")
        self.speed_at(25.)
        self.assertFalse(self.ticks(20, 0.))
        self.assertEqual(self.printer.console, [])
    def test_no_warning_without_an_rpm_pin(self):
        self.make()
        self.speed_at(50.)
        self.assertFalse(self.ticks(20, None))
        self.assertEqual(self.printer.console, [])

    # Groups of several fans
    TWO = BASE + """
[fan_curve bay fan_2]
pin: PC6
tachometer_pin: PB0

[fan_curve rear]
pin: PC7
sensors: host_temp
"""
    def test_fans_in_a_group_run_together(self):
        self.make(self.TWO)
        self.assertEqual([f.fan.pin for f in self.fc.fans], ['PA8', 'PC6'])
        self.fc._update(0.)
        self.mcu.temp = 50.
        self.fc._update(0.)
        self.assertEqual([f.fan.speed for f in self.fc.fans], [.65, .65])
        rear = self.printer.objects['fan_curve rear']
        self.assertEqual(len(rear.fans), 1)
        self.assertEqual(rear.fans[0].fan.speed, 0.)
    def test_each_fan_is_watched_and_listed(self):
        self.make(self.TWO)
        self.fc.fans[0].fan.rpm, self.fc.fans[1].fan.rpm = 900., 0.
        for i in range(10):
            self.fc._update(0.)
        self.assertEqual([f.stalled for f in self.fc.fans], [False, True])
        self.assertEqual(len(self.printer.console), 1)
        self.assertIn("fan 'bay fan_2'", self.printer.console[0])
        self.assertIn("Fan 'bay fan_2': 30% (0 rpm), NOT SPINNING",
                      self.command())
        for name in ("heater_fan bay", "heater_fan bay_fan_2"):
            self.assertIn(name, self.printer.objects)
    def test_fans_can_have_their_own_name(self):
        self.make(self.TWO + "[fan_curve bay fan_3]\nname: exhaust\npin: PC8\n"
                  "tachometer_pin: PB2\n")
        self.assertIn("heater_fan exhaust", self.printer.objects)
        self.assertNotIn("heater_fan bay_fan_3", self.printer.objects)
        self.fc.fans[2].fan.rpm = 0.
        for i in range(10):
            self.fc._update(0.)
        self.assertIn("fan 'exhaust'", self.printer.console[0])
    def test_section_order_does_not_matter(self):
        self.make("[fan_curve bay fan_2]\npin: PC6\n" + BASE)
        self.assertEqual([f.fan.pin for f in self.fc.fans], ['PA8', 'PC6'])
    def test_extra_fan_needs_its_group(self):
        with self.assertRaisesRegex(configparser.Error, r"needs a \[fan_curve x\]"):
            self.make(BASE + "[fan_curve x fan_2]\npin: PC6\n")
    def test_name_with_too_many_spaces(self):
        with self.assertRaisesRegex(configparser.Error, "can't contain spaces"):
            self.make(BASE + "[fan_curve my new bay]\npin: PC6\n")

# The same behaviour is expected on Klipper v0.12 and earlier
class LegacyFanCurveTest(FanCurveTest):
    fan_class = LegacyFan
    def test_speed_is_scheduled_in_the_future(self):
        self.make()
        self.speed_at(50.)
        value, print_time = self.fc.fans[0].fan.calls[-1]
        self.assertEqual(value, .65)
        self.assertGreater(print_time, 1000.)

if __name__ == '__main__':
    unittest.main()
