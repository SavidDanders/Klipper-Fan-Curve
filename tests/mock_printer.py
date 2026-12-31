# A pretend printer for trying the fan curve editor without a real one.
#
# Run from the project folder, then open http://127.0.0.1:7126/fan_curve/
#   python tests/mock_printer.py [--printing]
#
# It answers the few Moonraker requests the editor makes. Nothing is saved.
# To restart it, as Mainsail does, POST to /printer/restart. That loads the
# edited config through the real fan_curve.py, and takes a few seconds.
import configparser, http.server, json, math, os, re, sys, time
import urllib.parse
import test_fan_curve as fakes

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 7126

FILES = {
    'printer.cfg': """[include macros.cfg]
[include hardware/*.cfg]

[mcu]
serial: /dev/serial/by-id/usb-Klipper_example

[heater_bed]
heater_pin: PC9
sensor_pin: PC3

## Electronics bay
[temperature_fan pi_fan]
pin: PC6   # FAN1
sensor_type: temperature_host
control: watermark
max_delta: 5.0
target_temp: 45
kick_start_time: 0.5

## Part cooling
[fan]
pin: PA8

[board_pins]
aliases:
    EXP1_1=PB5, EXP1_2=PA15

[temperature_sensor raspberry_pi]
sensor_type: temperature_host

[tmc2240 stepper_x]
cs_pin: PD1

#*# <---------------------- SAVE_CONFIG ---------------------->
#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.
#*#
#*# [heater_bed]
#*# control = pid
""",
    'macros.cfg': """[gcode_macro FANS_OFF]
gcode:
    SET_TEMPERATURE_FAN_TARGET TEMPERATURE_FAN=pi_fan TARGET=0
""",
    'hardware/toolhead.cfg': """[heater_fan hotend_fan]
pin: nhk:gpio5

[temperature_sensor chamber]
sensor_type: Generic 3950
sensor_pin: nhk:gpio28
""",
}

# As the installer leaves it
with open(os.path.join(HERE, '..', 'fan_curve.cfg')) as f:
    FILES['fan_curve.cfg'] = f.read()

# Colors picked in Mainsail or Fluidd
COLORS = {'mainsail': {'primary': '#F30909', 'logo': '#FF0005'}}
SITE = {'defaultMode': 'dark'}
# Sections whose fan is stuck
STALLED = set()

class Klipper:
    def __init__(self, printing):
        self.job = 'printing' if printing else 'standby'
        self.restarted = -math.inf
        self.restart()
    def starting(self, seconds=5.):
        return time.monotonic() - self.restarted < seconds
    def restart(self):
        self.groups, self.objects, self.config = [], {}, {}
        self.state, self.message = 'ready', 'Printer is ready'
        try:
            self._load()
        except Exception as e:
            self.state, self.message = 'error', str(e)
    def _read(self, name, parser):
        # Klipper reads includes in place
        text = FILES[name]
        for line in text.split('\n'):
            m = re.match(r'\[include (.+)\]', line)
            if not m:
                continue
            pattern = m.group(1).replace('.', r'\.').replace('*', '[^/]*')
            found = [f for f in FILES if re.fullmatch(pattern, f)]
            if not found and '*' not in m.group(1):
                raise configparser.Error("Include file '%s' does not exist"
                                         % (m.group(1),))
            for f in found:
                self._read(f, parser)
        lines = [l.split('#')[0] for l in text.split('\n')
                 if not l.startswith('[include ')]
        parser.read_string('\n'.join(lines))
    def _load(self):
        parser = configparser.RawConfigParser(strict=False)
        self._read('printer.cfg', parser)
        self.config = {s: dict(parser.items(s)) for s in parser.sections()}
        printer = self.printer = fakes.Printer()
        self.objects = printer.objects
        self._check_pins(parser)
        for name in parser.sections():
            if name.startswith('temperature_sensor '):
                self.objects[name] = fakes.Sensor(40.)
            elif name.startswith('tmc2240 '):
                self.objects[name] = fakes.Sensor(None)
        module = fakes.load_module(fakes.ModernFan)
        for name in parser.sections():
            if not name.startswith('fan_curve '):
                continue
            printer.add_object(name, module.load_config_prefix(
                fakes.Config(printer, parser, name)))
        printer.send_event('klippy:connect')
        printer.send_event('klippy:ready')
        self.groups = [o for o in self.objects.values()
                       if isinstance(o, module.FanCurve)]
    def _check_pins(self, parser):
        seen = {}
        for name in parser.sections():
            for option, value in parser.items(name):
                if not re.search(r'(^|_)pins?$', option):
                    continue
                for pin in value.split(','):
                    pin = pin.strip().lstrip('!^~')
                    if pin in seen and 'multi_pin' not in pin:
                        raise configparser.Error(
                            "pin %s used multiple times in config" % (pin,))
                    seen[pin] = name
        for section, values in self.config.items():
            m = re.match(r'multi_pin:(.+)', values.get('pin', ''))
            if m and 'multi_pin ' + m.group(1) not in self.config:
                raise configparser.Error("multi_pin not configured")
    def update(self):
        wave = math.sin(time.time() / 15.)
        for i, (name, obj) in enumerate(sorted(self.objects.items())):
            if isinstance(obj, fakes.Sensor) and obj.temp is not None:
                obj.temp = 38. + 5. * i + 6. * wave
        for group in self.groups:
            for fan in group.fans:
                owner = group if fan is group.fans[0] else fan
                name = [n for n, o in self.objects.items() if o is owner][0]
                if 'tachometer_pin' in self.config[name]:
                    fan.fan.rpm = (0. if name in STALLED
                                   else fan.fan.speed * 1800.)
            group._update(0.)
    def query(self, wanted):
        self.update()
        known = {
            'configfile': {'config': self.config},
            'print_stats': {'state': self.job},
            'webhooks': {'state': 'startup' if self.starting() else self.state},
            'mcu': {'mcu_constants': {'MCU': 'stm32f103xe'}},
        }
        result = {}
        for name, fields in wanted.items():
            obj = self.objects.get(name)
            if name in known:
                status = known[name]
            elif hasattr(obj, 'get_status'):
                status = obj.get_status(0.)
            else:
                continue
            result[name] = {f: status.get(f) for f in fields or status}
        return result
    def script(self, line):
        m = re.fullmatch(r'FAN_CURVE FAN=(\S+) CURVE="(.*)"', line)
        group = m and self.objects.get('fan_curve ' + m.group(1))
        if group not in self.groups:
            raise fakes.CommandError("Unknown command: " + line)
        group.cmd_FAN_CURVE(fakes.GCmd(CURVE=m.group(2)))

class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path = urllib.parse.urlparse(path).path
        for prefix, folder in (('/fan_curve/', '../gui'), ('/tests/', '.')):
            if path.startswith(prefix):
                name = os.path.basename(path) or 'index.html'
                return os.path.join(HERE, folder, name)
        return os.path.join(HERE, 'missing')
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        http.server.SimpleHTTPRequestHandler.end_headers(self)
    def reply(self, data, status=200, kind='application/json'):
        body = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def offline(self):
        # Klipper can't be reached at first when it restarts
        if not self.path.startswith('/printer/') or not klipper.starting(2.5):
            return False
        self.reply({'error': {'message': 'Klippy Host not connected'}}, 503)
        return True
    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        if self.offline():
            return
        if path.startswith('/server/files/config/'):
            text = FILES.get(path[len('/server/files/config/'):])
            if text is None:
                return self.reply({'error': {'message': 'Not found'}}, 404)
            return self.reply(text.encode(), kind='text/plain')
        if path == '/server/files/list':
            return self.reply({'result': [{'path': f} for f in FILES]})
        if path == '/config.json':
            return self.reply(SITE)
        if path == '/server/database/item':
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            name = query['namespace'][0]
            if name not in COLORS:
                return self.reply({'error': {'message': 'Not found'}}, 404)
            return self.reply({'result': {'value': COLORS[name]}})
        if path == '/printer/info':
            return self.reply({'result': {
                'state': 'startup' if klipper.starting() else klipper.state,
                'state_message': klipper.message,
                'config_file': '/home/pi/printer_data/config/printer.cfg'}})
        if path == '/printer/objects/list':
            return self.reply({'result': {'objects': [
                n for n, o in klipper.objects.items()
                if hasattr(o, 'get_status')] + ['mcu', 'print_stats']}})
        http.server.SimpleHTTPRequestHandler.do_GET(self)
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        if self.path == '/server/files/upload':
            fields = {}
            boundary = self.headers['Content-Type'].split('boundary=')[1]
            for part in body.split(b'--' + boundary.encode())[1:-1]:
                head, value = part.split(b'\r\n\r\n', 1)
                name = re.search(rb' name="([^"]+)"', head).group(1).decode()
                fields[name] = value[:-2].decode()
                m = re.search(rb'filename="([^"]+)"', head)
                if m:
                    fields['filename'] = m.group(1).decode()
            folder = fields.get('path')
            name = (folder + '/' if folder else '') + fields['filename']
            FILES[name] = fields['file']
            return self.reply({'result': {}}, 201)
        data = json.loads(body or b'{}')
        if self.offline():
            return
        if self.path == '/mock/stalled': # only for trying out a stuck fan
            STALLED.clear()
            STALLED.update(data)
            return self.reply({'result': 'ok'})
        if self.path == '/mock/colors': # only for trying out other colors
            COLORS.clear()
            COLORS.update(data['colors'])
            SITE.clear()
            SITE.update(data['site'])
            return self.reply({'result': 'ok'})
        if self.path == '/printer/objects/query':
            return self.reply(
                {'result': {'status': klipper.query(data['objects'])}})
        if self.path == '/mock/job': # only for trying out a print
            klipper.job = data['state']
            return self.reply({'result': 'ok'})
        if self.path == '/printer/restart':
            klipper.restart()
            klipper.restarted = time.monotonic()
            return self.reply({'result': 'ok'})
        if self.path == '/printer/gcode/script':
            try:
                klipper.script(data['script'])
            except Exception as e:
                return self.reply({'error': {'message': str(e)}}, 400)
            return self.reply({'result': 'ok'})
        self.reply({'error': {'message': 'Not found'}}, 404)
    def log_message(self, *args):
        pass

if __name__ == '__main__':
    klipper = Klipper('--printing' in sys.argv)
    print("Open http://127.0.0.1:%d/fan_curve/" % (PORT,), flush=True)
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT),
                                    Handler).serve_forever()
