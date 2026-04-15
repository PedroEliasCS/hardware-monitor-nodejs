#include <string>
#include <cstring>
#include <sstream>
#include <cstdio>
#include <vcclr.h>
#include <msclr/marshal_cppstd.h>

#using "System.dll"

using namespace System;
using namespace System::Collections::Generic;
using namespace System::Globalization;
using namespace System::IO;
using namespace System::Reflection;
using namespace msclr::interop;

namespace {

gcroot<Object^> g_computer;
gcroot<Assembly^> g_lhmAssembly;
gcroot<Object^> g_updateVisitor;
gcroot<String^> g_bridgeDir;
bool g_initialized = false;
bool g_dependenciesLoaded = false;
bool g_resolverInstalled = false;
std::string g_lastError;
std::string g_sensorsJson;
long long g_lastTempDebugTicks = 0;

void SetLastError(const std::string& message) {
  g_lastError = message;
}

String^ FlattenException(Exception^ ex) {
  if (ex == nullptr) {
    return String::Empty;
  }

  String^ text = ex->GetType()->Name + " : " + ex->Message;
  Exception^ inner = ex->InnerException;
  int depth = 0;
  while (inner != nullptr && depth < 8) {
    text += " | inner[" + depth.ToString() + "] " + inner->GetType()->Name + " : " + inner->Message;
    inner = inner->InnerException;
    depth += 1;
  }

  return text;
}

void SetLastErrorFromException(Exception^ ex, const char* context) {
  String^ full = gcnew String(context);
  full = full + " : " + FlattenException(ex);
  g_lastError = marshal_as<std::string>(full);
}

std::string ToStdString(String^ value) {
  if (value == nullptr) {
    return std::string();
  }

  return marshal_as<std::string>(value);
}

std::string ToStdString(Object^ value) {
  if (value == nullptr) {
    return std::string();
  }

  return ToStdString(value->ToString());
}

void AppendJsonEscaped(std::ostringstream& out, const std::string& text) {
  for (char ch : text) {
    switch (ch) {
      case '"':
        out << "\\\"";
        break;
      case '\\':
        out << "\\\\";
        break;
      case '\n':
        out << "\\n";
        break;
      case '\r':
        out << "\\r";
        break;
      case '\t':
        out << "\\t";
        break;
      default:
        if (static_cast<unsigned char>(ch) < 0x20) {
          out << ' ';
        } else {
          out << ch;
        }
        break;
    }
  }
}

void AppendJsonString(std::ostringstream& out, const std::string& value) {
  out << '"';
  AppendJsonEscaped(out, value);
  out << '"';
}

Object^ GetPropertyValue(Object^ target, String^ propertyName) {
  if (target == nullptr) {
    return nullptr;
  }

  PropertyInfo^ prop = target->GetType()->GetProperty(propertyName);
  if (prop == nullptr) {
    return nullptr;
  }

  return prop->GetValue(target, nullptr);
}

bool TrySetBoolProperty(Object^ target, String^ propertyName, bool value) {
  if (target == nullptr) {
    return false;
  }

  PropertyInfo^ prop = target->GetType()->GetProperty(propertyName);
  if (prop == nullptr || !prop->CanWrite) {
    return false;
  }

  prop->SetValue(target, value, nullptr);
  return true;
}

bool TryInvokeVoid(Object^ target, String^ methodName) {
  if (target == nullptr) {
    return false;
  }

  MethodInfo^ method = target->GetType()->GetMethod(methodName, gcnew array<Type^>{});
  if (method == nullptr) {
    return false;
  }

  method->Invoke(target, nullptr);
  return true;
}

bool TryInvokeVoidSingleArg(Object^ target, String^ methodName, Object^ arg) {
  if (target == nullptr || arg == nullptr) {
    return false;
  }

  array<MethodInfo^>^ methods = target->GetType()->GetMethods();
  for each (MethodInfo ^ method in methods) {
    if (!String::Equals(method->Name, methodName, StringComparison::Ordinal)) {
      continue;
    }

    array<ParameterInfo^>^ parameters = method->GetParameters();
    if (parameters == nullptr || parameters->Length != 1) {
      continue;
    }

    method->Invoke(target, gcnew array<Object^>{arg});
    return true;
  }

  return false;
}

Assembly^ ResolveAssembly(Object^ sender, ResolveEventArgs^ args) {
  if (String::IsNullOrWhiteSpace(g_bridgeDir)) {
    return nullptr;
  }

  AssemblyName^ requested = gcnew AssemblyName(args->Name);
  String^ candidate = Path::Combine(g_bridgeDir, requested->Name + ".dll");
  if (!File::Exists(candidate)) {
    return nullptr;
  }

  try {
    return Assembly::LoadFrom(candidate);
  }
  catch (FileLoadException^) {
    array<Byte>^ raw = File::ReadAllBytes(candidate);
    return Assembly::Load(raw);
  }

  return nullptr;
}

void EnsureDependenciesLoaded() {
  if (g_dependenciesLoaded) {
    return;
  }

  String^ location = Assembly::GetExecutingAssembly()->Location;
  g_bridgeDir = Path::GetDirectoryName(location);

  if (!g_resolverInstalled) {
    AppDomain::CurrentDomain->AssemblyResolve += gcnew ResolveEventHandler(&ResolveAssembly);
    g_resolverInstalled = true;
  }

  String^ hidPath = Path::Combine(g_bridgeDir, "HidSharp.dll");
  if (File::Exists(hidPath)) {
    try {
      Assembly::LoadFrom(hidPath);
    }
    catch (FileLoadException^) {
      array<Byte>^ hidRaw = File::ReadAllBytes(hidPath);
      Assembly::Load(hidRaw);
    }
  }

  String^ lhmPath = Path::Combine(g_bridgeDir, "LibreHardwareMonitorLib.dll");
  if (!File::Exists(lhmPath)) {
    throw gcnew FileNotFoundException("LibreHardwareMonitorLib.dll not found in bridge directory.", lhmPath);
  }

  try {
    g_lhmAssembly = Assembly::LoadFrom(lhmPath);
  }
  catch (FileLoadException^) {
    array<Byte>^ lhmRaw = File::ReadAllBytes(lhmPath);
    g_lhmAssembly = Assembly::Load(lhmRaw);
  }

  g_dependenciesLoaded = true;
}

Object^ CreateComputer() {
  Assembly^ lhmAssembly = g_lhmAssembly;
  if (lhmAssembly == nullptr) {
    return nullptr;
  }

  Type^ computerType = lhmAssembly->GetType("LibreHardwareMonitor.Hardware.Computer", true, false);
  Object^ computer = Activator::CreateInstance(computerType);

  TrySetBoolProperty(computer, "IsCpuEnabled", true);
  TrySetBoolProperty(computer, "IsGpuEnabled", true);
  TrySetBoolProperty(computer, "IsMotherboardEnabled", true);
  TrySetBoolProperty(computer, "IsControllerEnabled", true);
  TrySetBoolProperty(computer, "IsMemoryEnabled", false);
  TrySetBoolProperty(computer, "IsStorageEnabled", false);
  TrySetBoolProperty(computer, "IsNetworkEnabled", false);
  TryInvokeVoid(computer, "Open");

  Type^ updateVisitorType = lhmAssembly->GetType("LibreHardwareMonitor.Hardware.UpdateVisitor", false, false);
  if (updateVisitorType != nullptr) {
    g_updateVisitor = Activator::CreateInstance(updateVisitorType);
  } else {
    g_updateVisitor = nullptr;
  }

  return computer;
}

void UpdateRecursive(Object^ hardware);

void UpdateComputerSnapshot(Object^ computer) {
  if (computer == nullptr) {
    return;
  }

  Object^ visitor = g_updateVisitor;
  if (visitor != nullptr) {
    // On some hosts, the visitor alone does not update all sensors (e.g., AMD CPU temperature).
    // Run visitor + recursive scan to force a full refresh.
    TryInvokeVoidSingleArg(computer, "Accept", visitor);
  }

  Object^ hardwareObj = GetPropertyValue(computer, "Hardware");
  System::Collections::IEnumerable^ hardwareList = dynamic_cast<System::Collections::IEnumerable^>(hardwareObj);
  if (hardwareList == nullptr) {
    return;
  }

  for each (Object ^ hardware in hardwareList) {
    UpdateRecursive(hardware);
  }
}

void UpdateRecursive(Object^ hardware) {
  if (hardware == nullptr) {
    return;
  }

  TryInvokeVoid(hardware, "Update");

  Object^ subHardwareObj = GetPropertyValue(hardware, "SubHardware");
  System::Collections::IEnumerable^ subHardwareList = dynamic_cast<System::Collections::IEnumerable^>(subHardwareObj);
  if (subHardwareList == nullptr) {
    return;
  }

  for each (Object ^ subHardware in subHardwareList) {
    UpdateRecursive(subHardware);
  }
}

int SensorPriority(String^ sensorName, array<String^>^ preferredTerms) {
  if (String::IsNullOrWhiteSpace(sensorName)) {
    return 0;
  }

  String^ lower = sensorName->ToLowerInvariant();
  for (int i = 0; i < preferredTerms->Length; i++) {
    if (lower->Contains(preferredTerms[i])) {
      return preferredTerms->Length - i;
    }
  }

  return 1;
}

String^ GetEnumName(Object^ target, String^ propertyName) {
  Object^ value = GetPropertyValue(target, propertyName);
  if (value == nullptr) {
    return String::Empty;
  }

  return value->ToString();
}

bool IsGpuHardware(String^ hardwareType) {
  if (String::IsNullOrWhiteSpace(hardwareType)) {
    return false;
  }

  return hardwareType->StartsWith("Gpu", StringComparison::OrdinalIgnoreCase);
}

double ToDoubleValue(Object^ valueObject);
bool IsFiniteNumber(double value);
List<Object^>^ EnumerateSensors();

bool IsPlausibleFanRpm(double value) {
  return IsFiniteNumber(value) && value > 0.0 && value <= 20000.0;
}

bool IsLikelyBoardFanSource(String^ hardwareType) {
  if (String::IsNullOrWhiteSpace(hardwareType)) {
    return false;
  }

  return String::Equals(hardwareType, "Motherboard", StringComparison::OrdinalIgnoreCase) ||
         String::Equals(hardwareType, "SuperIO", StringComparison::OrdinalIgnoreCase) ||
         String::Equals(hardwareType, "EmbeddedController", StringComparison::OrdinalIgnoreCase) ||
         String::Equals(hardwareType, "Controller", StringComparison::OrdinalIgnoreCase);
}

bool IsSameSensor(Object^ left, Object^ right) {
  if (left == nullptr || right == nullptr) {
    return false;
  }

  Object^ leftIdObj = GetPropertyValue(left, "Identifier");
  Object^ rightIdObj = GetPropertyValue(right, "Identifier");
  String^ leftId = leftIdObj != nullptr ? leftIdObj->ToString() : nullptr;
  String^ rightId = rightIdObj != nullptr ? rightIdObj->ToString() : nullptr;
  if (String::IsNullOrWhiteSpace(leftId) || String::IsNullOrWhiteSpace(rightId)) {
    return Object::ReferenceEquals(left, right);
  }

  return String::Equals(leftId, rightId, StringComparison::OrdinalIgnoreCase);
}

int ScoreFanSensor(Object^ sensor, array<String^>^ preferredTerms) {
  if (sensor == nullptr) {
    return -1;
  }

  String^ sensorType = GetEnumName(sensor, "SensorType");
  if (!String::Equals(sensorType, "Fan", StringComparison::OrdinalIgnoreCase)) {
    return -1;
  }

  Object^ valueObj = GetPropertyValue(sensor, "Value");
  if (valueObj == nullptr) {
    return -1;
  }

  double value = ToDoubleValue(valueObj);
  if (!IsPlausibleFanRpm(value)) {
    return -1;
  }

  String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));
  int score = SensorPriority(sensorName, preferredTerms) * 100;

  Object^ hardware = GetPropertyValue(sensor, "Hardware");
  String^ hardwareType = GetEnumName(hardware, "HardwareType");
  if (IsLikelyBoardFanSource(hardwareType)) {
    score += 20;
  }

  score += static_cast<int>(Math::Min(value, 5000.0) / 100.0);
  return score;
}

Object^ SelectBestFanSensor(List<Object^>^ sensors, array<String^>^ preferredTerms, Object^ excludeSensor) {
  Object^ best = nullptr;
  int bestScore = -1;

  for each (Object ^ sensor in sensors) {
    if (excludeSensor != nullptr && IsSameSensor(sensor, excludeSensor)) {
      continue;
    }

    int score = ScoreFanSensor(sensor, preferredTerms);
    if (score > bestScore) {
      bestScore = score;
      best = sensor;
    }
  }

  return best;
}

int SensorValueToInt(Object^ sensor) {
  if (sensor == nullptr) {
    return 0;
  }

  Object^ value = GetPropertyValue(sensor, "Value");
  if (value == nullptr) {
    return 0;
  }

  double rpm = ToDoubleValue(value);
  if (!IsPlausibleFanRpm(rpm)) {
    return 0;
  }

  return static_cast<int>(Math::Round(rpm));
}

void ResolveFans(int& cpuFanRpm, int& chassisFanRpm) {
  List<Object^>^ sensors = EnumerateSensors();

  array<String^>^ cpuTerms = gcnew array<String^>{"cpu", "cpu fan", "pump", "aio", "water"};
  array<String^>^ chassisTerms = gcnew array<String^>{"chassis", "system", "sys", "case", "rear", "front", "top"};
  array<String^>^ anyTerms = gcnew array<String^>(0);

  Object^ cpuSensor = SelectBestFanSensor(sensors, cpuTerms, nullptr);
  if (cpuSensor == nullptr) {
    cpuSensor = SelectBestFanSensor(sensors, anyTerms, nullptr);
  }

  Object^ chassisSensor = SelectBestFanSensor(sensors, chassisTerms, cpuSensor);
  if (chassisSensor == nullptr) {
    chassisSensor = SelectBestFanSensor(sensors, anyTerms, cpuSensor);
  }

  cpuFanRpm = SensorValueToInt(cpuSensor);
  chassisFanRpm = SensorValueToInt(chassisSensor);
}

double ToDoubleValue(Object^ valueObject);

bool IsFiniteNumber(double value) {
  return !Double::IsNaN(value) && !Double::IsInfinity(value);
}

bool IsPlausibleTemperature(double value, double minInclusive, double maxInclusive) {
  return IsFiniteNumber(value) && value >= minInclusive && value <= maxInclusive;
}

bool ContainsAnyToken(String^ text, array<String^>^ tokens) {
  if (String::IsNullOrWhiteSpace(text)) {
    return false;
  }

  String^ lower = text->ToLowerInvariant();
  for each (String ^ token in tokens) {
    if (lower->Contains(token)) {
      return true;
    }
  }

  return false;
}

int ScoreCpuTemperatureCandidate(Object^ sensor, bool strictCpuHardware) {
  Object^ hardware = GetPropertyValue(sensor, "Hardware");
  String^ hardwareType = GetEnumName(hardware, "HardwareType");
  String^ sensorType = GetEnumName(sensor, "SensorType");
  String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));
  Object^ valueObj = GetPropertyValue(sensor, "Value");

  array<String^>^ strongTempHints = gcnew array<String^>{"tdie", "tctl", "package", "cpu package", "cpu temperature", "cpu temp", "ccd", "peci", "die"};
  bool isTemperatureType = String::Equals(sensorType, "Temperature", StringComparison::OrdinalIgnoreCase);
  bool hasStrongTempHint = ContainsAnyToken(sensorName, strongTempHints);

  if (!isTemperatureType && !hasStrongTempHint) {
    return -1;
  }

  if (valueObj == nullptr) {
    return -1;
  }

  double value = ToDoubleValue(valueObj);
  if (!IsPlausibleTemperature(value, 0.1, 125.0)) {
    return -1;
  }

  if (strictCpuHardware && !String::Equals(hardwareType, "Cpu", StringComparison::OrdinalIgnoreCase)) {
    return -1;
  }

  array<String^>^ positiveStrong = gcnew array<String^>{"cpu", "package", "tdie", "tctl", "core max", "die", "peci", "ccd"};
  array<String^>^ positiveMedium = gcnew array<String^>{"core", "socket"};
  array<String^>^ negative = gcnew array<String^>{"gpu", "pch", "chipset", "vrm", "ssd", "hdd", "nvme", "ambient", "motherboard", "mainboard"};

  int score = 0;
  if (isTemperatureType) {
    score += 25;
  }

  if (String::Equals(hardwareType, "Cpu", StringComparison::OrdinalIgnoreCase)) {
    score += 200;
  }

  if (ContainsAnyToken(sensorName, positiveStrong)) {
    score += 100;
  }

  if (ContainsAnyToken(sensorName, positiveMedium)) {
    score += 20;
  }

  if (ContainsAnyToken(sensorName, negative)) {
    score -= 120;
  }

  if (!strictCpuHardware && (String::Equals(hardwareType, "Motherboard", StringComparison::OrdinalIgnoreCase) ||
      String::Equals(hardwareType, "SuperIO", StringComparison::OrdinalIgnoreCase) ||
      String::Equals(hardwareType, "EmbeddedController", StringComparison::OrdinalIgnoreCase))) {
    score += 15;
  }

  if (!strictCpuHardware && score < 0) {
    return -1;
  }

  return score;
}

double ToDoubleValue(Object^ valueObject) {
  if (valueObject == nullptr) {
    return 0.0;
  }

  return Convert::ToDouble(valueObject, CultureInfo::InvariantCulture);
}

void AddSensorsFromHardware(Object^ hardware, List<Object^>^ sensors) {
  Object^ sensorsObj = GetPropertyValue(hardware, "Sensors");
  System::Collections::IEnumerable^ sensorList = dynamic_cast<System::Collections::IEnumerable^>(sensorsObj);
  if (sensorList == nullptr) {
    return;
  }

  for each (Object ^ sensor in sensorList) {
    sensors->Add(sensor);
  }
}

void CollectSensorsRecursive(Object^ hardware, List<Object^>^ sensors) {
  if (hardware == nullptr) {
    return;
  }

  AddSensorsFromHardware(hardware, sensors);

  Object^ subObj = GetPropertyValue(hardware, "SubHardware");
  System::Collections::IEnumerable^ subList = dynamic_cast<System::Collections::IEnumerable^>(subObj);
  if (subList == nullptr) {
    return;
  }

  for each (Object ^ sub in subList) {
    CollectSensorsRecursive(sub, sensors);
  }
}

List<Object^>^ EnumerateSensors() {
  List<Object^>^ sensors = gcnew List<Object^>();
  Object^ computer = g_computer;
  if (!g_initialized || computer == nullptr) {
    return sensors;
  }

  Object^ hardwareObj = GetPropertyValue(computer, "Hardware");
  System::Collections::IEnumerable^ hardwareList = dynamic_cast<System::Collections::IEnumerable^>(hardwareObj);
  if (hardwareList == nullptr) {
    return sensors;
  }

  UpdateComputerSnapshot(computer);

  for each (Object ^ hardware in hardwareList) {
    CollectSensorsRecursive(hardware, sensors);
  }

  return sensors;
}

std::string BuildSensorsJson() {
  List<Object^>^ sensors = EnumerateSensors();

  std::ostringstream out;
  out << "{\"count\":" << sensors->Count << ",\"sensors\":[";

  bool first = true;
  int index = 0;
  for each (Object ^ sensor in sensors) {
    if (!first) {
      out << ',';
    }
    first = false;

    Object^ hardware = GetPropertyValue(sensor, "Hardware");
    std::string hardwareType = ToStdString(GetEnumName(hardware, "HardwareType"));
    std::string hardwareName = ToStdString(safe_cast<String^>(GetPropertyValue(hardware, "Name")));
    std::string sensorType = ToStdString(GetEnumName(sensor, "SensorType"));
    std::string sensorName = ToStdString(safe_cast<String^>(GetPropertyValue(sensor, "Name")));
    std::string identifier = ToStdString(GetPropertyValue(sensor, "Identifier"));

    Object^ valueObj = GetPropertyValue(sensor, "Value");
    Object^ minObj = GetPropertyValue(sensor, "Min");
    Object^ maxObj = GetPropertyValue(sensor, "Max");

    double value = ToDoubleValue(valueObj);
    double minValue = ToDoubleValue(minObj);
    double maxValue = ToDoubleValue(maxObj);

    bool hasValue = valueObj != nullptr && IsFiniteNumber(value);
    bool hasMin = minObj != nullptr && IsFiniteNumber(minValue);
    bool hasMax = maxObj != nullptr && IsFiniteNumber(maxValue);

    out << "{\"index\":" << index
        << ",\"hardwareType\":";
    AppendJsonString(out, hardwareType);
    out << ",\"hardwareName\":";
    AppendJsonString(out, hardwareName);
    out << ",\"sensorType\":";
    AppendJsonString(out, sensorType);
    out << ",\"name\":";
    AppendJsonString(out, sensorName);
    out << ",\"identifier\":";
    AppendJsonString(out, identifier);

    out << ",\"value\":";
    if (hasValue) {
      out << value;
    } else {
      out << "null";
    }

    out << ",\"min\":";
    if (hasMin) {
      out << minValue;
    } else {
      out << "null";
    }

    out << ",\"max\":";
    if (hasMax) {
      out << maxValue;
    } else {
      out << "null";
    }

    out << '}';
    index += 1;
  }

  out << "]}";
  return out.str();
}

void DebugPrintTemperatureSnapshot(List<Object^>^ sensors, Object^ best, int bestScore) {
  const long long nowTicks = DateTime::UtcNow.Ticks;
  const long long minIntervalTicks = static_cast<long long>(TimeSpan::TicksPerSecond) * 2;
  if ((nowTicks - g_lastTempDebugTicks) < minIntervalTicks) {
    return;
  }

  g_lastTempDebugTicks = nowTicks;

  std::ostringstream header;
  header << "[bridge-temp] snapshot count=" << sensors->Count;
  if (best != nullptr) {
    Object^ bestHardware = GetPropertyValue(best, "Hardware");
    std::string bestHardwareType = ToStdString(GetEnumName(bestHardware, "HardwareType"));
    std::string bestSensorType = ToStdString(GetEnumName(best, "SensorType"));
    std::string bestName = ToStdString(safe_cast<String^>(GetPropertyValue(best, "Name")));
    std::string bestIdentifier = ToStdString(GetPropertyValue(best, "Identifier"));
    Object^ bestValueObj = GetPropertyValue(best, "Value");
    const bool hasBestValue = (bestValueObj != nullptr);
    const double bestValue = ToDoubleValue(bestValueObj);

    header << " bestScore=" << bestScore
           << " best=[" << bestHardwareType << "/" << bestSensorType << "]"
           << " " << bestName
           << " (" << bestIdentifier << ")"
           << " value=";
    if (hasBestValue && IsFiniteNumber(bestValue)) {
      header << bestValue;
    } else {
      header << "null";
    }
  } else {
    header << " best=<none>";
  }

  std::fprintf(stderr, "%s\n", header.str().c_str());

  for each (Object ^ sensor in sensors) {
    Object^ hardware = GetPropertyValue(sensor, "Hardware");
    String^ hardwareType = GetEnumName(hardware, "HardwareType");
    String^ sensorType = GetEnumName(sensor, "SensorType");
    String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));

    bool isTemperature = String::Equals(sensorType, "Temperature", StringComparison::OrdinalIgnoreCase);
    bool isCpu = String::Equals(hardwareType, "Cpu", StringComparison::OrdinalIgnoreCase);

    bool isCpuSupportSignal = false;
    if (isCpu) {
      bool isPowerOrLoad =
          String::Equals(sensorType, "Power", StringComparison::OrdinalIgnoreCase) ||
          String::Equals(sensorType, "Load", StringComparison::OrdinalIgnoreCase);

      if (isPowerOrLoad && !String::IsNullOrWhiteSpace(sensorName)) {
        String^ lower = sensorName->ToLowerInvariant();
        isCpuSupportSignal =
            lower->Contains("package") ||
            lower->Contains("cpu total") ||
            lower->Contains("core max") ||
            lower->Contains("tdie") ||
            lower->Contains("tctl");
      }
    }

    if (!isTemperature && !isCpuSupportSignal) {
      continue;
    }

    Object^ valueObj = GetPropertyValue(sensor, "Value");
    Object^ minObj = GetPropertyValue(sensor, "Min");
    Object^ maxObj = GetPropertyValue(sensor, "Max");
    const double value = ToDoubleValue(valueObj);
    const double minValue = ToDoubleValue(minObj);
    const double maxValue = ToDoubleValue(maxObj);
    const bool hasValue = valueObj != nullptr && IsFiniteNumber(value);
    const bool hasMin = minObj != nullptr && IsFiniteNumber(minValue);
    const bool hasMax = maxObj != nullptr && IsFiniteNumber(maxValue);

    std::ostringstream line;
    line << "[bridge-temp]"
         << " [" << ToStdString(hardwareType) << "/" << ToStdString(sensorType) << "]"
         << " " << ToStdString(sensorName)
         << " (" << ToStdString(GetPropertyValue(sensor, "Identifier")) << ")"
         << " value=";
    if (hasValue) {
      line << value;
    } else {
      line << "null";
    }
    line << " min=";
    if (hasMin) {
      line << minValue;
    } else {
      line << "null";
    }
    line << " max=";
    if (hasMax) {
      line << maxValue;
    } else {
      line << "null";
    }

    std::fprintf(stderr, "%s\n", line.str().c_str());
  }

  std::fflush(stderr);
}

double ResolveCpuTemperature() {
  List<Object^>^ sensors = EnumerateSensors();
  Object^ best = nullptr;
  int bestScore = -1;

  for each (Object ^ sensor in sensors) {
    int score = ScoreCpuTemperatureCandidate(sensor, true);
    if (score > bestScore) {
      bestScore = score;
      best = sensor;
    }
  }

  if (best == nullptr) {
    for each (Object ^ sensor in sensors) {
      int score = ScoreCpuTemperatureCandidate(sensor, false);
      if (score > bestScore) {
        bestScore = score;
        best = sensor;
      }
    }
  }

  if (best == nullptr) {
    // Final fallback: use any plausible non-GPU temperature.
    double maxTemp = 0.0;
    for each (Object ^ sensor in sensors) {
      Object^ hardware = GetPropertyValue(sensor, "Hardware");
      String^ hardwareType = GetEnumName(hardware, "HardwareType");
      String^ sensorType = GetEnumName(sensor, "SensorType");
      String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));
      Object^ valueObj = GetPropertyValue(sensor, "Value");

      array<String^>^ strongTempHints = gcnew array<String^>{"tdie", "tctl", "package", "cpu package", "cpu temperature", "cpu temp", "ccd", "peci", "die"};
      bool isTemperatureType = String::Equals(sensorType, "Temperature", StringComparison::OrdinalIgnoreCase);
      bool hasStrongTempHint = ContainsAnyToken(sensorName, strongTempHints);

      if (!isTemperatureType && !hasStrongTempHint) {
        continue;
      }

      if (IsGpuHardware(hardwareType) || valueObj == nullptr) {
        continue;
      }

      double value = ToDoubleValue(valueObj);
      if (IsPlausibleTemperature(value, 10.0, 150.0) && value > maxTemp) {
        maxTemp = value;
      }
    }

    if (maxTemp > 0.0) {
      return maxTemp;
    }
  }

  DebugPrintTemperatureSnapshot(sensors, best, bestScore);

  Object^ value = GetPropertyValue(best, "Value");
  if (best == nullptr || value == nullptr) {
    return 0.0;
  }

  double bestValue = ToDoubleValue(value);
  return IsPlausibleTemperature(bestValue, 0.1, 150.0) ? bestValue : 0.0;
}

double ResolveCpuLoad() {
  array<String^>^ terms = gcnew array<String^>{"cpu total", "total"};
  Object^ best = nullptr;
  int bestScore = -1;

  for each (Object ^ sensor in EnumerateSensors()) {
    Object^ hardware = GetPropertyValue(sensor, "Hardware");
    String^ hardwareType = GetEnumName(hardware, "HardwareType");
    String^ sensorType = GetEnumName(sensor, "SensorType");
    String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));

    if (String::Equals(hardwareType, "Cpu", StringComparison::OrdinalIgnoreCase) &&
        String::Equals(sensorType, "Load", StringComparison::OrdinalIgnoreCase)) {
      int score = SensorPriority(sensorName, terms);
      if (score > bestScore) {
        bestScore = score;
        best = sensor;
      }
    }
  }

  Object^ value = GetPropertyValue(best, "Value");
  if (best == nullptr || value == nullptr) {
    return 0.0;
  }

  return ToDoubleValue(value);
}

double ResolveGpuTemperature() {
  array<String^>^ terms = gcnew array<String^>{"gpu core", "core", "hot spot", "junction"};
  Object^ best = nullptr;
  int bestScore = -1;

  for each (Object ^ sensor in EnumerateSensors()) {
    Object^ hardware = GetPropertyValue(sensor, "Hardware");
    String^ hardwareType = GetEnumName(hardware, "HardwareType");
    String^ sensorType = GetEnumName(sensor, "SensorType");
    String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));

    if (IsGpuHardware(hardwareType) && String::Equals(sensorType, "Temperature", StringComparison::OrdinalIgnoreCase)) {
      int score = SensorPriority(sensorName, terms);
      if (score > bestScore) {
        bestScore = score;
        best = sensor;
      }
    }
  }

  Object^ value = GetPropertyValue(best, "Value");
  if (best == nullptr || value == nullptr) {
    return 0.0;
  }

  return ToDoubleValue(value);
}

double ResolveGpuLoad() {
  array<String^>^ terms = gcnew array<String^>{"gpu core", "gpu", "core", "total"};
  Object^ best = nullptr;
  int bestScore = -1;

  for each (Object ^ sensor in EnumerateSensors()) {
    Object^ hardware = GetPropertyValue(sensor, "Hardware");
    String^ hardwareType = GetEnumName(hardware, "HardwareType");
    String^ sensorType = GetEnumName(sensor, "SensorType");
    String^ sensorName = safe_cast<String^>(GetPropertyValue(sensor, "Name"));

    if (IsGpuHardware(hardwareType) && String::Equals(sensorType, "Load", StringComparison::OrdinalIgnoreCase)) {
      int score = SensorPriority(sensorName, terms);
      if (score > bestScore) {
        bestScore = score;
        best = sensor;
      }
    }
  }

  Object^ value = GetPropertyValue(best, "Value");
  if (best == nullptr || value == nullptr) {
    return 0.0;
  }

  return ToDoubleValue(value);
}

}  // namespace

extern "C" __declspec(dllexport) int __cdecl LhmInit() {
  try {
    Object^ computer = g_computer;
    if (g_initialized && computer != nullptr) {
      SetLastError("");
      return 1;
    }

    EnsureDependenciesLoaded();
    g_computer = CreateComputer();
    Object^ createdComputer = g_computer;
    if (createdComputer == nullptr) {
      SetLastError("LhmInit: failed to create Computer instance via reflection.");
      return 0;
    }

    g_initialized = true;

    SetLastError("");
    return 1;
  }
  catch (Exception^ ex) {
    SetLastErrorFromException(ex, "LhmInit");
    return 0;
  }
}

extern "C" __declspec(dllexport) int __cdecl LhmReadSensors(
    double* cpuTemp,
    double* cpuLoad,
    double* gpuTemp,
    double* gpuLoad,
    int* cpuFan,
    int* chassisFan) {
  try {
    Object^ computer = g_computer;
    if (!g_initialized || computer == nullptr) {
      SetLastError("LhmReadSensors: Computer not initialized.");
      return 0;
    }

    if (cpuTemp != nullptr) {
      *cpuTemp = ResolveCpuTemperature();
    }
    if (cpuLoad != nullptr) {
      *cpuLoad = ResolveCpuLoad();
    }
    if (gpuTemp != nullptr) {
      *gpuTemp = ResolveGpuTemperature();
    }
    if (gpuLoad != nullptr) {
      *gpuLoad = ResolveGpuLoad();
    }

    int resolvedCpuFan = 0;
    int resolvedChassisFan = 0;
    ResolveFans(resolvedCpuFan, resolvedChassisFan);
    if (cpuFan != nullptr) {
      *cpuFan = resolvedCpuFan;
    }
    if (chassisFan != nullptr) {
      *chassisFan = resolvedChassisFan;
    }

    SetLastError("");
    return 1;
  }
  catch (Exception^ ex) {
    SetLastErrorFromException(ex, "LhmReadSensors");
    return 0;
  }
}

extern "C" __declspec(dllexport) const char* __cdecl LhmListSensorsJson() {
  try {
    Object^ computer = g_computer;
    if (!g_initialized || computer == nullptr) {
      SetLastError("LhmListSensorsJson: Computer not initialized.");
      g_sensorsJson = "{\"count\":0,\"sensors\":[],\"note\":\"Computer not initialized\"}";
      return g_sensorsJson.c_str();
    }

    g_sensorsJson = BuildSensorsJson();
    SetLastError("");
    return g_sensorsJson.c_str();
  }
  catch (Exception^ ex) {
    SetLastErrorFromException(ex, "LhmListSensorsJson");
    g_sensorsJson = "{\"count\":0,\"sensors\":[],\"note\":\"Failed to list sensors\"}";
    return g_sensorsJson.c_str();
  }
}

extern "C" __declspec(dllexport) void __cdecl LhmShutdown() {
  try {
    Object^ computer = g_computer;
    if (g_initialized && computer != nullptr) {
      TryInvokeVoid(computer, "Close");
      g_computer = nullptr;
      g_updateVisitor = nullptr;
      g_initialized = false;
    }
    SetLastError("");
  }
  catch (Exception^ ex) {
    SetLastErrorFromException(ex, "LhmShutdown");
  }
}

extern "C" __declspec(dllexport) const char* __cdecl LhmGetLastError() {
  return g_lastError.c_str();
}
