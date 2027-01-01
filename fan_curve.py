# Set a fan's speed from a temperature curve
#
# Install as klippy/extras/fan_curve.py. See README.md for configuration.
#
# This file may be distributed under the terms of the GNU GPLv3 license.
import logging, math
from . import fan

UPDATE_TIME = 1.
PIN_MIN_TIME = 0.100
# Seconds at 0 rpm before a fan counts as stalled, so it has time to spin up
STALL_TIME = 5.

# Points outside these temperatures are usually typos, and could leave the fan
# slow however hot things get. A [fan_curve] section can change them with
# min_temp and max_temp. gui/config.js has the same defaults.
DEFAULT_LIMITS = (0., 150.)
KELVIN_TO_CELSIUS = -273.15
MAX_HYSTERESIS = 20.

# Never stops the fan: MCU and host sensors can't see stepper driver heat
DEFAULT_CURVE = "40: 30%, 50: 45%, 60: 70%, 70: 100%"

def parse_speed(text):
    text = text.strip()
    if text.endswith('%'):
        speed = float(text[:-1]) / 100.
    else:
        speed = float(text)
    if not 0. <= speed <= 1.:
        raise ValueError("speed '%s' must be 0%% to 100%% (or 0.0 to 1.0)"
                         % (text,))
    return speed

# Parse "temp: speed" points separated by commas and/or newlines
def parse_curve(text, min_speed, limits):
    points = []
    for item in text.replace('\n', ',').split(','):
        item = item.strip()
        if not item:
            continue
        temp, sep, speed = item.partition(':')
        try:
            temp = float(temp)
            if not sep or math.isnan(temp) or math.isinf(temp):
                raise ValueError()
        except ValueError:
            raise ValueError("can't read '%s', expected 'temperature: speed'"
                             " such as '40: 30%%'" % (item,))
        if not limits[0] <= temp <= limits[1]:
            raise ValueError("the temperature in '%s' must be %g to %g"
                             % (item, limits[0], limits[1]))
        try:
            speed = parse_speed(speed)
        except ValueError as e:
            raise ValueError("can't read '%s': %s" % (item, e))
        if 0. < speed < min_speed:
            raise ValueError("'%s' is below min_speed (%.0f%%)"
                             % (item, min_speed * 100.))
        points.append((temp, speed))
    if not points:
        raise ValueError("at least one point is needed")
    points.sort()
    for (t1, s1), (t2, s2) in zip(points, points[1:]):
        if t1 == t2:
            raise ValueError("%g is listed more than once" % (t1,))
        if s2 < s1:
            raise ValueError("the fan would slow down between %g and %g"
                             % (t1, t2))
    return points

# Read the limits from [fan_curve], the section without a name
def read_limits(config):
    if not config.has_section('fan_curve'):
        return DEFAULT_LIMITS
    config = config.getsection('fan_curve')
    low = config.getfloat('min_temp', DEFAULT_LIMITS[0],
                          minval=KELVIN_TO_CELSIUS)
    high = config.getfloat('max_temp', max(low + 1., DEFAULT_LIMITS[1]),
                           above=low)
    return (low, high)

def format_curve(points):
    return ", ".join(["%g: %g%%" % (t, round(s * 100., 2)) for t, s in points])

# Straight lines between points, flat beyond either end
def interpolate(points, temp):
    if temp <= points[0][0]:
        return points[0][1]
    for (t1, s1), (t2, s2) in zip(points, points[1:]):
        if temp <= t2:
            return s1 + (s2 - s1) * (temp - t1) / (t2 - t1)
    return points[-1][1]

# Mainsail and Fluidd only list fan types they know. This makes the fan
# appear there as a read-only "heater_fan".
class FanDisplay:
    def __init__(self, fan):
        self.fan = fan
    def get_status(self, eventtime):
        return self.fan.get_status(eventtime)

# One fan of a group, with its own pin, PWM settings and tachometer
class GroupFan:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.group, name = parse_name(config)
        self.name = config.get('name', name).strip()
        display_name = "heater_fan " + self.name.replace(' ', '_')
        if config.has_section(display_name):
            raise config.error(
                "[%s] and [%s] can't share a name, please rename one"
                % (config.get_name(), display_name))
        if not config.has_section("fan_curve " + self.group):
            raise config.error("[%s] needs a [fan_curve %s] section"
                               % (config.get_name(), self.group))
        self.fan = fan.Fan(config, default_shutdown_speed=1.)
        # Klipper v0.12 and earlier use set_speed(print_time, value)
        first_arg = fan.Fan.set_speed.__code__.co_varnames[1]
        self.is_legacy_fan = first_arg == 'print_time'
        self.still_time = 0.
        self.stalled = False
        self.printer.add_object(display_name, FanDisplay(self.fan))
    def set_speed(self, speed):
        if not self.is_legacy_fan:
            self.fan.set_speed(speed)
            return
        curtime = self.printer.get_reactor().monotonic()
        print_time = self.fan.get_mcu().estimated_print_time(curtime)
        self.fan.set_speed(print_time + PIN_MIN_TIME, speed)
    # Warn when a fan with a tachometer_pin should be spinning but isn't
    def check_stall(self, eventtime):
        status = self.fan.get_status(eventtime)
        if status.get('rpm') is None:
            return
        if status['rpm'] or not status['speed']:
            if self.stalled and status['rpm']:
                self._tell("Fan '%s' is spinning again" % (self.name,))
            self.still_time = 0.
            self.stalled = False
            return
        self.still_time += UPDATE_TIME
        if self.still_time >= STALL_TIME and not self.stalled:
            self.stalled = True
            self._tell("WARNING: fan '%s' should be spinning, but reads 0 rpm."
                       " Check the fan and its wiring." % (self.name,))
    def _tell(self, msg):
        logging.info("fan_curve: %s", msg)
        # Not an error ("!!"), because that can make OctoPrint stop the print
        self.printer.lookup_object('gcode').respond_info(msg)
    def get_status(self, eventtime):
        status = dict(self.fan.get_status(eventtime))
        status['stalled'] = self.stalled
        return status

# [fan_curve bay] is a group and its first fan. [fan_curve bay fan_2] adds
# another fan to it.
def parse_name(config):
    parts = config.get_name().split()[1:]
    if len(parts) > 2:
        raise config.error("The name in [%s] can't contain spaces"
                           % (config.get_name(),))
    return parts[0], " ".join(parts)

class FanCurve:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.name = parse_name(config)[0]
        self.sensor_names = [n for n in config.getlist('sensors') if n]
        if not self.sensor_names:
            raise config.error("Option 'sensors' in section '%s' is empty"
                               % (config.get_name(),))
        self.min_speed = config.getfloat('min_speed', 0.2,
                                         minval=0., maxval=1.)
        self.hysteresis = config.getfloat('hysteresis', 2., minval=0.,
                                          maxval=MAX_HYSTERESIS)
        self.limits = read_limits(config)
        try:
            self.curve = parse_curve(config.get('curve', DEFAULT_CURVE),
                                     self.min_speed, self.limits)
        except ValueError as e:
            raise config.error("Option 'curve' in section '%s': %s"
                               % (config.get_name(), e))
        self.fans = [GroupFan(config)]
        self.sensors = []
        self.temperature = None
        self.curve_temp = None
        self.last_speed = 0.
        self.missing = []
        self.printer.register_event_handler("klippy:connect",
                                            self._handle_connect)
        self.printer.register_event_handler("klippy:ready",
                                            self._handle_ready)
        gcode = self.printer.lookup_object('gcode')
        gcode.register_mux_command("FAN_CURVE", "FAN", self.name,
                                   self.cmd_FAN_CURVE,
                                   desc=self.cmd_FAN_CURVE_help)
    def _handle_connect(self):
        eventtime = self.printer.get_reactor().monotonic()
        for name in self.sensor_names:
            obj = self.printer.lookup_object("temperature_sensor " + name,
                                             None)
            if obj is None:
                obj = self.printer.lookup_object(name, None)
            if obj is None:
                raise self.printer.config_error(
                    "[fan_curve %s]: sensor '%s' not found. Is there a"
                    " [temperature_sensor %s] section?"
                    % (self.name, name, name))
            if (not hasattr(obj, 'get_status')
                or 'temperature' not in obj.get_status(eventtime)):
                raise self.printer.config_error(
                    "[fan_curve %s]: '%s' does not report a temperature"
                    % (self.name, name))
            # When reading fails, a [temperature_sensor] keeps its last value,
            # but the Pi or I2C sensor behind it drops to 0
            sensor = getattr(obj, 'sensor', None)
            if (hasattr(sensor, 'get_status')
                and 'temperature' in sensor.get_status(eventtime)):
                obj = sensor
            self.sensors.append((name, obj))
        self.fans += [obj for name, obj in
                      self.printer.lookup_objects("fan_curve")
                      if isinstance(obj, GroupFan) and obj.group == self.name]
    def _handle_ready(self):
        reactor = self.printer.get_reactor()
        reactor.register_timer(self._update, reactor.monotonic() + UPDATE_TIME)
    # Return the hottest reading, or None if the readings can't be trusted
    def _read_sensors(self, eventtime):
        temps = []
        missing = []
        for name, obj in self.sensors:
            temp = obj.get_status(eventtime)['temperature']
            if temp is None:
                # Normal for a TMC driver while its motor is off
                continue
            if not temp or math.isnan(temp):
                # Klipper sensors report exactly 0 until their first reading
                missing.append(name)
                continue
            temps.append(temp)
        if not temps and not missing:
            missing = [name for name, obj in self.sensors]
        if missing != self.missing:
            self.missing = missing
            if missing:
                logging.warning("fan_curve %s: no reading from %s, running"
                                " fan at full speed", self.name,
                                ", ".join(missing))
            else:
                logging.info("fan_curve %s: all sensors reading", self.name)
        if missing:
            return None
        return max(temps)
    def _calc_speed(self, temp):
        if temp is None:
            self.curve_temp = None
            return 1.
        # Speed up right away, but only slow down once the temperature has
        # dropped by the hysteresis amount.
        if self.curve_temp is None or temp > self.curve_temp:
            self.curve_temp = temp
        elif temp < self.curve_temp - self.hysteresis:
            self.curve_temp = temp + self.hysteresis
        speed = interpolate(self.curve, self.curve_temp)
        if speed <= 0.:
            return 0.
        # Whole percent steps avoid constant tiny adjustments
        return max(self.min_speed, round(speed, 2))
    def _update(self, eventtime):
        for group_fan in self.fans:
            group_fan.check_stall(eventtime)
        self.temperature = self._read_sensors(eventtime)
        speed = self._calc_speed(self.temperature)
        if speed != self.last_speed:
            self.last_speed = speed
            for group_fan in self.fans:
                group_fan.set_speed(speed)
        return eventtime + UPDATE_TIME
    def get_status(self, eventtime):
        status = self.fans[0].get_status(eventtime)
        status['temperature'] = self.temperature
        status['curve'] = [list(p) for p in self.curve]
        return status
    cmd_FAN_CURVE_help = "Show a fan curve, or try out a new one"
    def cmd_FAN_CURVE(self, gcmd):
        text = gcmd.get('CURVE', None)
        if text is not None:
            try:
                self.curve = parse_curve(text, self.min_speed, self.limits)
            except ValueError as e:
                raise gcmd.error("FAN_CURVE: %s" % (e,))
            # Apply the new curve to the actual temperature
            self.curve_temp = None
            gcmd.respond_info(
                "Fan '%s' is now using this curve until Klipper restarts."
                " To keep it, put this in [fan_curve %s]:\ncurve: %s"
                % (self.name, self.name, format_curve(self.curve)))
            return
        eventtime = self.printer.get_reactor().monotonic()
        lines = []
        for group_fan in self.fans:
            line = "Fan '%s': %.0f%%" % (group_fan.name, self.last_speed * 100.)
            rpm = group_fan.get_status(eventtime).get('rpm')
            if rpm is not None:
                line += " (%.0f rpm)" % (rpm,)
            if group_fan.stalled:
                line += ", NOT SPINNING"
            lines.append(line)
        for name, obj in self.sensors:
            temp = obj.get_status(eventtime)['temperature']
            reading = "no reading"
            if temp:
                reading = "%.1f C" % (temp,)
            lines.append("%s: %s" % (name, reading))
        lines.append("curve: %s" % (format_curve(self.curve),))
        gcmd.respond_info("\n".join(lines))

# [fan_curve] without a name holds settings shared by every fan curve
class FanCurveSettings:
    def __init__(self, config):
        if config.get('pin', None) is not None:
            raise config.error("[fan_curve] needs a name to control a fan,"
                               " for example [fan_curve electronics_bay]")
        self.limits = read_limits(config)

def load_config(config):
    return FanCurveSettings(config)

def load_config_prefix(config):
    group, name = parse_name(config)
    if name != group:
        return GroupFan(config)
    return FanCurve(config)
