#include <napi.h>
#include <string>
#include <mutex>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <vector>
#include <algorithm>
#include <cctype>
#include <cstddef>
#include <optional>

#ifdef _WIN32
#include <windows.h>
#include <tlhelp32.h>
#include <Wbemidl.h>
#include <comdef.h>
#include <filesystem>
#pragma comment(lib, "wbemuuid.lib")
#endif

namespace {

struct HardwareStats {
  double cpuLoad = 0.0;
  bool hasCpuLoad = false;
  double cpuTemperatureC = 0.0;
  bool hasCpuTemperatureC = false;
  double gpuTemperatureC = 0.0;
  bool hasGpuTemperatureC = false;
  double gpuLoadPercent = 0.0;
  bool hasGpuLoadPercent = false;
  int cpuFanRpm = 0;
  bool hasCpuFanRpm = false;
  int chassisFanRpm = 0;
  bool hasChassisFanRpm = false;
  std::string source = "unavailable";
  std::string note;
};

struct CpuTempSensorProbe {
  std::string name;
  std::string identifier;
  double value = 0.0;
  bool valueParsed = false;
};

class SensorEngine {
 public:
  bool Init(std::string& note) {
    std::lock_guard<std::mutex> lock(mu_);
    if (initialized_) {
      note.clear();
      return true;
    }

#ifdef _WIN32
    if (TryLoadLibreBridge(note)) {
      initialized_ = true;
      bridgeStatusNote_.clear();
      return true;
    }

    bridgeStatusNote_ = note;
    note = "Libre bridge unavailable. Native fallback enabled.";
    initialized_ = true;
    return true;
#else
    note = "Native addon is implemented only for Windows.";
    initialized_ = false;
    return false;
#endif
  }

  HardwareStats Read() {
    std::lock_guard<std::mutex> lock(mu_);
    HardwareStats stats;

#ifdef _WIN32
    if (bridgeLoaded_ && readBridge_ != nullptr) {
      double cpuTemp = 0.0;
      double cpuLoad = 0.0;
      double gpuTemp = 0.0;
      double gpuLoad = 0.0;
      int cpuFan = 0;
      int chassisFan = 0;

      int result = readBridge_(&cpuTemp, &cpuLoad, &gpuTemp, &gpuLoad, &cpuFan, &chassisFan);
      if (result == 1) {
        stats.hasCpuLoad = true;
        stats.cpuLoad = cpuLoad;
        stats.hasCpuTemperatureC = cpuTemp > 0;
        stats.cpuTemperatureC = cpuTemp;
        stats.hasGpuTemperatureC = gpuTemp > 0;
        stats.gpuTemperatureC = gpuTemp;
        stats.hasGpuLoadPercent = gpuLoad >= 0;
        stats.gpuLoadPercent = gpuLoad;
        stats.hasCpuFanRpm = cpuFan > 0;
        stats.cpuFanRpm = cpuFan;
        stats.hasChassisFanRpm = chassisFan > 0;
        stats.chassisFanRpm = chassisFan;
        stats.source = "libre-bridge";
        stats.note.clear();

        // If the bridge does not return CPU temperature, try ACPI before returning.
        if (!stats.hasCpuTemperatureC) {
          double acpiTemp = 0.0;
          std::string acpiNote;
          if (TryReadAcpiTemperature(acpiTemp, acpiNote)) {
            stats.hasCpuTemperatureC = true;
            stats.cpuTemperatureC = acpiTemp;
            stats.source = "libre-bridge+acpi";
            stats.note = "CPU temperature via ACPI (Libre bridge without CPU temperature).";
          } else {
            double hwinfoTemp = 0.0;
            std::string hwinfoNote;
            if (TryReadHwinfoTemperature(hwinfoTemp, hwinfoNote)) {
              stats.hasCpuTemperatureC = true;
              stats.cpuTemperatureC = hwinfoTemp;
              stats.source = "libre-bridge+hwinfo";
              stats.note = "CPU temperature via HWiNFO Shared Memory (Libre bridge without CPU temperature).";
            } else {
              stats.note = BuildMissingCpuTempNote();
            }
          }
        }

        return stats;
      }

      const char* bridgeError = getLastErrorBridge_ != nullptr ? getLastErrorBridge_() : nullptr;
      if (bridgeError != nullptr && std::strlen(bridgeError) > 0) {
        stats.note = std::string("Libre bridge loaded, but read failed: ") + bridgeError;
      } else {
        stats.note = "Libre bridge loaded, but sensor read failed (LhmReadSensors returned an error).";
      }
    }

    ReadFallback(stats);
#else
    stats.note = "Native addon is implemented only for Windows.";
#endif
    return stats;
  }

  std::string ReadAllSensorsRaw() {
    std::lock_guard<std::mutex> lock(mu_);

#ifdef _WIN32
    if (bridgeLoaded_ && listSensorsJsonBridge_ != nullptr) {
      const char* payload = listSensorsJsonBridge_();
      if (payload != nullptr && std::strlen(payload) > 0) {
        return std::string(payload);
      }

      if (getLastErrorBridge_ != nullptr) {
        const char* bridgeError = getLastErrorBridge_();
        if (bridgeError != nullptr && std::strlen(bridgeError) > 0) {
          return std::string("{\"count\":0,\"sensors\":[],\"source\":\"libre-bridge\",\"note\":\"") +
                 bridgeError + "\"}";
        }
      }

      return "{\"count\":0,\"sensors\":[],\"source\":\"libre-bridge\",\"note\":\"Bridge returned no sensors payload.\"}";
    }

    return "{\"count\":0,\"sensors\":[],\"source\":\"unavailable\",\"note\":\"Sensors bridge unavailable on this host.\"}";
#else
    return "{\"count\":0,\"sensors\":[],\"source\":\"unsupported\",\"note\":\"Native addon is implemented only for Windows.\"}";
#endif
  }

  void Shutdown() {
    std::lock_guard<std::mutex> lock(mu_);
#ifdef _WIN32
    if (bridgeLoaded_ && shutdownBridge_ != nullptr) {
      shutdownBridge_();
    }

    if (bridgeModule_ != nullptr) {
      FreeLibrary(bridgeModule_);
      bridgeModule_ = nullptr;
    }

    bridgeLoaded_ = false;
    initBridge_ = nullptr;
    readBridge_ = nullptr;
    listSensorsJsonBridge_ = nullptr;
    shutdownBridge_ = nullptr;
    getLastErrorBridge_ = nullptr;
#endif
    initialized_ = false;
  }

 private:
#ifdef _WIN32
  static std::optional<CpuTempSensorProbe> ParseFirstCpuTemperatureSensor(const std::string& json) {
    size_t searchPos = 0;
    while (true) {
      const size_t objectStart = json.find("{\"index\":", searchPos);
      if (objectStart == std::string::npos) {
        return std::nullopt;
      }

      const size_t objectEnd = json.find('}', objectStart);
      if (objectEnd == std::string::npos) {
        return std::nullopt;
      }

      const std::string object = json.substr(objectStart, objectEnd - objectStart + 1);
      searchPos = objectEnd + 1;

      if (object.find("\"hardwareType\":\"Cpu\"") == std::string::npos) {
        continue;
      }

      if (object.find("\"sensorType\":\"Temperature\"") == std::string::npos) {
        continue;
      }

      CpuTempSensorProbe probe;

      const auto readStringField = [&](const char* key) -> std::string {
        const std::string prefix = std::string("\"") + key + "\":\"";
        const size_t keyPos = object.find(prefix);
        if (keyPos == std::string::npos) {
          return std::string();
        }

        const size_t valueStart = keyPos + prefix.size();
        const size_t valueEnd = object.find('"', valueStart);
        if (valueEnd == std::string::npos || valueEnd <= valueStart) {
          return std::string();
        }

        return object.substr(valueStart, valueEnd - valueStart);
      };

      probe.name = readStringField("name");
      probe.identifier = readStringField("identifier");

      const std::string valuePrefix = "\"value\":";
      const size_t valuePos = object.find(valuePrefix);
      if (valuePos != std::string::npos) {
        const size_t numberStart = valuePos + valuePrefix.size();
        const size_t numberEnd = object.find(',', numberStart);
        if (numberEnd != std::string::npos && numberEnd > numberStart) {
          const std::string token = object.substr(numberStart, numberEnd - numberStart);
          if (token != "null") {
            try {
              probe.value = std::stod(token);
              probe.valueParsed = true;
            } catch (...) {
              probe.valueParsed = false;
            }
          }
        }
      }

      return probe;
    }
  }

  static std::string ToLowerAsciiLocal(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(), [](unsigned char ch) {
      return static_cast<char>(std::tolower(ch));
    });
    return text;
  }

  static bool IsAnyProcessRunning(const std::vector<std::string>& processNames) {
    if (processNames.empty()) {
      return false;
    }

    std::vector<std::string> targets;
    targets.reserve(processNames.size());
    for (const auto& name : processNames) {
      targets.push_back(ToLowerAsciiLocal(name));
    }

    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) {
      return false;
    }

    PROCESSENTRY32W entry;
    entry.dwSize = sizeof(entry);

    bool found = false;
    if (Process32FirstW(snapshot, &entry)) {
      do {
        std::wstring ws(entry.szExeFile);
        std::string exe(ws.begin(), ws.end());
        std::string lowerExe = ToLowerAsciiLocal(exe);

        for (const auto& target : targets) {
          if (lowerExe == target || lowerExe == target + ".exe") {
            found = true;
            break;
          }
        }

        if (found) {
          break;
        }
      } while (Process32NextW(snapshot, &entry));
    }

    CloseHandle(snapshot);
    return found;
  }

  static bool IsHwinfoSharedMemoryAvailable() {
    static const char* kMappingNames[] = {
      "Global\\HWiNFO_SENS_SM2",
      "HWiNFO_SENS_SM2"
    };

    for (const char* name : kMappingNames) {
      HANDLE mapping = OpenFileMappingA(FILE_MAP_READ, FALSE, name);
      if (mapping != nullptr) {
        CloseHandle(mapping);
        return true;
      }
    }

    return false;
  }

  std::string BuildMissingCpuTempNote() {
    const bool hwinfoRunning = IsAnyProcessRunning({"HWiNFO64", "HWiNFO32", "HWiNFO64S", "HWiNFO64A"});
    const bool hwmonitorRunning = IsAnyProcessRunning({"HWMonitor"});
    const bool hwinfoSharedMemory = IsHwinfoSharedMemoryAvailable();

    std::string guidance;
    if (hwinfoRunning && !hwinfoSharedMemory) {
      guidance = " HWiNFO detected, but Shared Memory is not enabled. In HWiNFO: Settings > Shared Memory Support.";
    } else if (!hwinfoRunning) {
      guidance = " For temperature fallback, start HWiNFO (Sensors-only mode) with Shared Memory Support enabled.";
      if (hwmonitorRunning) {
        guidance += " HWMonitor detected, but this backend does not read HWMonitor Shared Memory.";
      }
    }

    if (bridgeLoaded_ && listSensorsJsonBridge_ != nullptr) {
      const char* payload = listSensorsJsonBridge_();
      if (payload != nullptr && std::strlen(payload) > 0) {
        std::optional<CpuTempSensorProbe> probe = ParseFirstCpuTemperatureSensor(std::string(payload));
        if (probe.has_value()) {
          const CpuTempSensorProbe& sensor = probe.value();
          if (sensor.valueParsed && sensor.value <= 0.0) {
                 std::string label = sensor.name.empty() ? "(unnamed)" : sensor.name;
                 std::string ident = sensor.identifier.empty() ? "(no identifier)" : sensor.identifier;
                 return std::string("CPU temperature sensor detected in Libre, but value is zero: ") +
                   label + " [" + ident + "]. ACPI and HWiNFO are also unavailable." + guidance;
          }

          return "CPU temperature sensor detected in Libre, but without a valid value. ACPI and HWiNFO are unavailable." + guidance;
        }
      }
    }

    return "CPU temperature unavailable via LibreHardwareMonitor, ACPI, and HWiNFO on this host." + guidance;
  }

  using LibreInitFn = int(__cdecl*)();
  using LibreReadFn = int(__cdecl*)(double*, double*, double*, double*, int*, int*);
  using LibreListSensorsJsonFn = const char* (__cdecl*)();
  using LibreShutdownFn = void(__cdecl*)();
  using LibreGetLastErrorFn = const char* (__cdecl*)();

  bool TryLoadLibreBridge(std::string& note) {
    std::string envPath;
    const char* env = std::getenv("LHM_BRIDGE_PATH");
    if (env != nullptr) {
      envPath = env;
    }

    std::vector<std::string> candidatePaths;
    if (!envPath.empty()) {
      candidatePaths.push_back(envPath);
    }

    candidatePaths.push_back("packages/native-monitor/lib/LibreHardwareMonitorBridge.dll");
    candidatePaths.push_back("lib/LibreHardwareMonitorBridge.dll");

    std::ostringstream errorDetails;
    for (const std::string& candidate : candidatePaths) {
      std::error_code ec;
      std::filesystem::path absolute = std::filesystem::absolute(std::filesystem::path(candidate), ec);
      std::string normalized = ec ? candidate : absolute.string();

      HMODULE module = LoadLibraryExA(normalized.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
      if (module != nullptr) {
        bridgeModule_ = module;
        break;
      }

      DWORD loadError = GetLastError();
      errorDetails << "[" << normalized << " -> error " << loadError << "] ";
    }

    if (bridgeModule_ == nullptr) {
      note = "Failed to load LibreHardwareMonitorBridge.dll. Attempts: " + errorDetails.str();
      return false;
    }

    initBridge_ = reinterpret_cast<LibreInitFn>(GetProcAddress(bridgeModule_, "LhmInit"));
    readBridge_ = reinterpret_cast<LibreReadFn>(GetProcAddress(bridgeModule_, "LhmReadSensors"));
    listSensorsJsonBridge_ = reinterpret_cast<LibreListSensorsJsonFn>(GetProcAddress(bridgeModule_, "LhmListSensorsJson"));
    shutdownBridge_ = reinterpret_cast<LibreShutdownFn>(GetProcAddress(bridgeModule_, "LhmShutdown"));
    getLastErrorBridge_ = reinterpret_cast<LibreGetLastErrorFn>(GetProcAddress(bridgeModule_, "LhmGetLastError"));

    if (initBridge_ == nullptr || readBridge_ == nullptr || shutdownBridge_ == nullptr ||
        getLastErrorBridge_ == nullptr) {
      note = "Bridge loaded without expected symbols (LhmInit/LhmReadSensors/LhmShutdown/LhmGetLastError).";
      FreeLibrary(bridgeModule_);
      bridgeModule_ = nullptr;
      return false;
    }

    int initResult = initBridge_();
    if (initResult != 1) {
      const char* bridgeError = getLastErrorBridge_ != nullptr ? getLastErrorBridge_() : nullptr;
      std::string details = (bridgeError != nullptr && std::strlen(bridgeError) > 0)
                                ? std::string(bridgeError)
                                : "no bridge details";
      note = "Failed to initialize Libre bridge: " + details;
      FreeLibrary(bridgeModule_);
      bridgeModule_ = nullptr;
      initBridge_ = nullptr;
      readBridge_ = nullptr;
      listSensorsJsonBridge_ = nullptr;
      shutdownBridge_ = nullptr;
      getLastErrorBridge_ = nullptr;
      return false;
    }

    bridgeLoaded_ = true;
    note.clear();
    return true;
  }

  static unsigned long long FileTimeToUInt64(const FILETIME& ft) {
    ULARGE_INTEGER li;
    li.LowPart = ft.dwLowDateTime;
    li.HighPart = ft.dwHighDateTime;
    return li.QuadPart;
  }

#pragma pack(push, 1)
  struct HwinfoSharedMemHeader {
    DWORD dwSignature;
    DWORD dwVersion;
    DWORD dwRevision;
    unsigned long long pollTime;
    DWORD dwOffsetOfSensorSection;
    DWORD dwSizeOfSensorElement;
    DWORD dwNumSensorElements;
    DWORD dwOffsetOfReadingSection;
    DWORD dwSizeOfReadingElement;
    DWORD dwNumReadingElements;
  };

  struct HwinfoSensorElement {
    DWORD dwSensorID;
    DWORD dwSensorInst;
    char szSensorNameOrig[128];
    char szSensorNameUser[128];
  };

  struct HwinfoReadingElement {
    DWORD tReading;
    DWORD dwSensorIndex;
    DWORD dwReadingID;
    char szLabelOrig[128];
    char szLabelUser[128];
    char szUnit[16];
    double Value;
    double ValueMin;
    double ValueMax;
    double ValueAvg;
  };
#pragma pack(pop)

  static std::string ToLowerAscii(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(), [](unsigned char ch) {
      return static_cast<char>(std::tolower(ch));
    });
    return text;
  }

  static std::string ReadAnsiField(const char* source, size_t maxLen) {
    if (source == nullptr) {
      return std::string();
    }

    size_t len = 0;
    while (len < maxLen && source[len] != '\0') {
      len += 1;
    }

    return std::string(source, len);
  }

  static bool ContainsAnyToken(const std::string& lowerText, const std::vector<std::string>& tokens) {
    for (const auto& token : tokens) {
      if (lowerText.find(token) != std::string::npos) {
        return true;
      }
    }

    return false;
  }

  static int ScoreHwinfoTempCandidate(const std::string& label, const std::string& sensorName) {
    const std::string text = ToLowerAscii(label + " " + sensorName);

    const std::vector<std::string> negative = {
      "gpu", "pch", "chipset", "ambient", "system", "motherboard", "mainboard", "ssd", "nvme", "hdd"
    };
    if (ContainsAnyToken(text, negative)) {
      return -1;
    }

    int score = 0;

    const std::vector<std::string> strong = {
      "cpu", "package", "tdie", "tctl", "peci", "ccd", "die"
    };
    if (ContainsAnyToken(text, strong)) {
      score += 120;
    }

    const std::vector<std::string> medium = {
      "core", "socket", "temperature", "temp"
    };
    if (ContainsAnyToken(text, medium)) {
      score += 40;
    }

    return score;
  }

  static bool IsPlausibleTemperature(double value) {
    return value > 0.0 && value <= 150.0;
  }

  bool TryReadHwinfoTemperature(double& temperatureC, std::string& note) {
    static const char* kMappingNames[] = {
      "Global\\HWiNFO_SENS_SM2",
      "HWiNFO_SENS_SM2"
    };

    HANDLE mapping = nullptr;
    for (const char* name : kMappingNames) {
      mapping = OpenFileMappingA(FILE_MAP_READ, FALSE, name);
      if (mapping != nullptr) {
        break;
      }
    }

    if (mapping == nullptr) {
      note = "HWiNFO Shared Memory unavailable.";
      return false;
    }

    const void* view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0);
    if (view == nullptr) {
      note = "Failed to map HWiNFO Shared Memory.";
      CloseHandle(mapping);
      return false;
    }

    bool ok = false;
    do {
      MEMORY_BASIC_INFORMATION mbi{};
      if (VirtualQuery(view, &mbi, sizeof(mbi)) == 0) {
        note = "Failed to inspect HWiNFO memory block.";
        break;
      }

      const size_t regionSize = static_cast<size_t>(mbi.RegionSize);
      const auto* base = reinterpret_cast<const unsigned char*>(view);
      if (regionSize < sizeof(HwinfoSharedMemHeader)) {
        note = "Invalid HWiNFO memory block.";
        break;
      }

      const auto* header = reinterpret_cast<const HwinfoSharedMemHeader*>(base);
      const size_t kMinReadingSize = offsetof(HwinfoReadingElement, Value) + sizeof(double);
      if (header->dwSizeOfSensorElement < sizeof(HwinfoSensorElement) ||
          header->dwSizeOfReadingElement < kMinReadingSize) {
        note = "Unsupported HWiNFO Shared Memory format.";
        break;
      }

      const size_t sensorOffset = static_cast<size_t>(header->dwOffsetOfSensorSection);
      const size_t sensorSize = static_cast<size_t>(header->dwSizeOfSensorElement);
      const size_t sensorCount = static_cast<size_t>(header->dwNumSensorElements);
      const size_t readingOffset = static_cast<size_t>(header->dwOffsetOfReadingSection);
      const size_t readingSize = static_cast<size_t>(header->dwSizeOfReadingElement);
      const size_t readingCount = static_cast<size_t>(header->dwNumReadingElements);

      if (sensorOffset > regionSize || readingOffset > regionSize) {
        note = "Invalid offsets in HWiNFO Shared Memory.";
        break;
      }

      if ((sensorCount > 0 && sensorSize > (regionSize - sensorOffset) / sensorCount) ||
          (readingCount > 0 && readingSize > (regionSize - readingOffset) / readingCount)) {
        note = "HWiNFO sensors table is out of memory bounds.";
        break;
      }

      double bestValue = 0.0;
      int bestScore = -1;

      for (size_t i = 0; i < readingCount; i++) {
        const auto* reading = reinterpret_cast<const HwinfoReadingElement*>(base + readingOffset + (i * readingSize));
        const double value = reading->Value;
        if (!IsPlausibleTemperature(value)) {
          continue;
        }

        const std::string unit = ToLowerAscii(ReadAnsiField(reading->szUnit, sizeof(reading->szUnit)));
        if (unit.find('c') == std::string::npos) {
          continue;
        }

        std::string label = ReadAnsiField(reading->szLabelUser, sizeof(reading->szLabelUser));
        if (label.empty()) {
          label = ReadAnsiField(reading->szLabelOrig, sizeof(reading->szLabelOrig));
        }

        std::string sensorName;
        if (reading->dwSensorIndex < sensorCount) {
          const auto* sensor = reinterpret_cast<const HwinfoSensorElement*>(base + sensorOffset + (static_cast<size_t>(reading->dwSensorIndex) * sensorSize));
          sensorName = ReadAnsiField(sensor->szSensorNameUser, sizeof(sensor->szSensorNameUser));
          if (sensorName.empty()) {
            sensorName = ReadAnsiField(sensor->szSensorNameOrig, sizeof(sensor->szSensorNameOrig));
          }
        }

        int score = ScoreHwinfoTempCandidate(label, sensorName);
        if (score > bestScore || (score == bestScore && value > bestValue)) {
          bestScore = score;
          bestValue = value;
        }
      }

      if (bestScore >= 0 && bestValue > 0.0) {
        temperatureC = bestValue;
        note.clear();
        ok = true;
      } else {
        note = "HWiNFO is running, but no compatible CPU temperature reading was found.";
      }
    } while (false);

    UnmapViewOfFile(view);
    CloseHandle(mapping);
    return ok;
  }

  void ReadFallback(HardwareStats& stats) {
    FILETIME idleTime;
    FILETIME kernelTime;
    FILETIME userTime;

    if (GetSystemTimes(&idleTime, &kernelTime, &userTime)) {
      unsigned long long idle = FileTimeToUInt64(idleTime);
      unsigned long long kernel = FileTimeToUInt64(kernelTime);
      unsigned long long user = FileTimeToUInt64(userTime);

      if (!hasCpuBaseline_) {
        prevIdle_ = idle;
        prevKernel_ = kernel;
        prevUser_ = user;
        hasCpuBaseline_ = true;
        stats.hasCpuLoad = true;
        stats.cpuLoad = 0.0;
      } else {
        unsigned long long idleDelta = idle - prevIdle_;
        unsigned long long kernelDelta = kernel - prevKernel_;
        unsigned long long userDelta = user - prevUser_;
        unsigned long long total = kernelDelta + userDelta;

        prevIdle_ = idle;
        prevKernel_ = kernel;
        prevUser_ = user;

        if (total > 0) {
          double busy = static_cast<double>(total - idleDelta);
          stats.hasCpuLoad = true;
          stats.cpuLoad = (busy * 100.0) / static_cast<double>(total);
        }
      }
    }

    double acpiTemp = 0.0;
    std::string acpiNote;
    if (TryReadAcpiTemperature(acpiTemp, acpiNote)) {
      stats.hasCpuTemperatureC = true;
      stats.cpuTemperatureC = acpiTemp;
      stats.source = "native-fallback";
      if (bridgeStatusNote_.empty()) {
        stats.note = "ACPI fallback active (Libre bridge unavailable).";
      } else {
        stats.note = "Bridge: " + bridgeStatusNote_ + " | ACPI fallback active.";
      }
    } else {
      double hwinfoTemp = 0.0;
      std::string hwinfoNote;
      if (TryReadHwinfoTemperature(hwinfoTemp, hwinfoNote)) {
        stats.hasCpuTemperatureC = true;
        stats.cpuTemperatureC = hwinfoTemp;
        stats.source = "native-fallback+hwinfo";
        if (bridgeStatusNote_.empty()) {
          stats.note = "HWiNFO fallback active.";
        } else {
          stats.note = "Bridge: " + bridgeStatusNote_ + " | HWiNFO fallback active.";
        }
      } else {
        stats.source = "unavailable";
        if (bridgeStatusNote_.empty()) {
          stats.note = acpiNote + " | HWiNFO: " + hwinfoNote;
        } else {
          stats.note = "Bridge: " + bridgeStatusNote_ + " | ACPI: " + acpiNote + " | HWiNFO: " + hwinfoNote;
        }
      }
    }
  }

  bool TryReadAcpiTemperature(double& temperatureC, std::string& note) {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool comReady = SUCCEEDED(hr) || hr == RPC_E_CHANGED_MODE;
    if (!comReady) {
      note = "Failed to initialize COM for ACPI reading.";
      return false;
    }

    IWbemLocator* pLoc = nullptr;
    hr = CoCreateInstance(CLSID_WbemLocator, nullptr, CLSCTX_INPROC_SERVER, IID_IWbemLocator,
                          reinterpret_cast<LPVOID*>(&pLoc));

    if (FAILED(hr) || pLoc == nullptr) {
      note = "Failed to create WMI locator.";
      CoUninitialize();
      return false;
    }

    IWbemServices* pSvc = nullptr;
    hr = pLoc->ConnectServer(_bstr_t(L"ROOT\\WMI"), nullptr, nullptr, nullptr, 0, nullptr, nullptr, &pSvc);

    if (FAILED(hr) || pSvc == nullptr) {
      note = "ROOT\\WMI namespace unavailable.";
      pLoc->Release();
      CoUninitialize();
      return false;
    }

    hr = CoSetProxyBlanket(pSvc, RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, nullptr, RPC_C_AUTHN_LEVEL_CALL,
                           RPC_C_IMP_LEVEL_IMPERSONATE, nullptr, EOAC_NONE);
    if (FAILED(hr)) {
      note = "No WMI permission for ACPI.";
      pSvc->Release();
      pLoc->Release();
      CoUninitialize();
      return false;
    }

    IEnumWbemClassObject* pEnumerator = nullptr;
    hr = pSvc->ExecQuery(bstr_t("WQL"), bstr_t("SELECT CurrentTemperature FROM MSAcpi_ThermalZoneTemperature"),
                         WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY, nullptr, &pEnumerator);

    if (FAILED(hr) || pEnumerator == nullptr) {
      note = "ACPI is not supported on this machine.";
      pSvc->Release();
      pLoc->Release();
      CoUninitialize();
      return false;
    }

    IWbemClassObject* pclsObj = nullptr;
    ULONG uReturn = 0;
    double sumC = 0.0;
    int count = 0;

    while (pEnumerator) {
      HRESULT nextHr = pEnumerator->Next(WBEM_INFINITE, 1, &pclsObj, &uReturn);
      if (uReturn == 0 || FAILED(nextHr)) {
        break;
      }

      VARIANT vtProp;
      VariantInit(&vtProp);
      if (SUCCEEDED(pclsObj->Get(L"CurrentTemperature", 0, &vtProp, 0, 0))) {
        if (vtProp.vt == VT_I4 || vtProp.vt == VT_UI4) {
          long raw = (vtProp.vt == VT_I4) ? vtProp.lVal : static_cast<long>(vtProp.ulVal);
          if (raw > 0) {
            sumC += (static_cast<double>(raw) / 10.0) - 273.15;
            count += 1;
          }
        }
      }

      VariantClear(&vtProp);
      pclsObj->Release();
      pclsObj = nullptr;
    }

    pEnumerator->Release();
    pSvc->Release();
    pLoc->Release();
    CoUninitialize();

    if (count == 0) {
      note = "WMI ACPI returned no temperature data.";
      return false;
    }

    temperatureC = sumC / static_cast<double>(count);
    return true;
  }

  bool initialized_ = false;
  bool bridgeLoaded_ = false;
  std::string bridgeStatusNote_;
  HMODULE bridgeModule_ = nullptr;
  LibreInitFn initBridge_ = nullptr;
  LibreReadFn readBridge_ = nullptr;
  LibreListSensorsJsonFn listSensorsJsonBridge_ = nullptr;
  LibreShutdownFn shutdownBridge_ = nullptr;
  LibreGetLastErrorFn getLastErrorBridge_ = nullptr;
  bool hasCpuBaseline_ = false;
  unsigned long long prevIdle_ = 0;
  unsigned long long prevKernel_ = 0;
  unsigned long long prevUser_ = 0;
#endif

  std::mutex mu_;
};

SensorEngine g_engine;

Napi::Value Init(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::string note;
  if (!g_engine.Init(note)) {
    Napi::TypeError::New(env, note).ThrowAsJavaScriptException();
    return env.Null();
  }
  return env.Undefined();
}

Napi::Value ReadSensors(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  HardwareStats stats = g_engine.Read();

  Napi::Object result = Napi::Object::New(env);
  result.Set("cpuLoad", stats.hasCpuLoad ? Napi::Number::New(env, stats.cpuLoad) : env.Null());
  result.Set("cpuTemperatureC", stats.hasCpuTemperatureC ? Napi::Number::New(env, stats.cpuTemperatureC) : env.Null());
  result.Set("gpuTemperatureC", stats.hasGpuTemperatureC ? Napi::Number::New(env, stats.gpuTemperatureC) : env.Null());
  result.Set("gpuLoadPercent", stats.hasGpuLoadPercent ? Napi::Number::New(env, stats.gpuLoadPercent) : env.Null());
  result.Set("cpuFanRpm", stats.hasCpuFanRpm ? Napi::Number::New(env, stats.cpuFanRpm) : env.Null());
  result.Set("chassisFanRpm", stats.hasChassisFanRpm ? Napi::Number::New(env, stats.chassisFanRpm) : env.Null());
  result.Set("source", Napi::String::New(env, stats.source));
  result.Set("note", stats.note.empty() ? env.Null() : Napi::String::New(env, stats.note));
  return result;
}

Napi::Value Shutdown(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  g_engine.Shutdown();
  return env.Undefined();
}

Napi::Value ReadAllSensorsRaw(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::string payload = g_engine.ReadAllSensorsRaw();
  return Napi::String::New(env, payload);
}

Napi::Object InitModule(Napi::Env env, Napi::Object exports) {
  exports.Set("init", Napi::Function::New(env, Init));
  exports.Set("readSensors", Napi::Function::New(env, ReadSensors));
  exports.Set("readAllSensorsRaw", Napi::Function::New(env, ReadAllSensorsRaw));
  exports.Set("shutdown", Napi::Function::New(env, Shutdown));
  return exports;
}

NODE_API_MODULE(native_monitor, InitModule)

}  // namespace
