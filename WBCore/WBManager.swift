//
//  WebBluetooth.swift
//  BasicBrowser
//
//  Copyright 2016-2017 Paul Theriault and David Park. All rights reserved.
//
//  Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//  You may obtain a copy of the License at
//
//  http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//  See the License for the specific language governing permissions and
//  limitations under the License.

import CoreBluetooth
import Foundation
import WebKit

protocol WBPicker {
    func showPicker(_: WBManager)
    func updatePicker()
}

open class WBManager: NSObject, CBCentralManagerDelegate,
    WBPopUpPickerViewDelegate
{

    // MARK: - Embedded types
    enum ManagerRequests: String {
        case device, requestDevice, getAvailability
    }

    // MARK: - Properties
    let realmID: String
    let debug = true
    let centralManager = CBCentralManager(delegate: nil, queue: nil)
    var devicePicker: WBPicker

    /// This is combined with the internal device ID to create the external device ID. Since there is one WBManager
    /// per JS realm that means a given device's UUID in a given JS environment will always be the same, but
    /// will be different in a different realm, so that you can't use that information to fingerprint the device.
    let uuid = UUID()
    let createdAt = Date()
    var isActive: Bool = true

    /// The devices selected by the user for use by this manager. Keyed by the UUID provided by the system.
    var devicesByInternalUUID = [UUID: WBDevice]()

    /// The devices selected by the user for use by this manager. Keyed by the UUID we create and pass to the web page.
    /// This seems to be for security purposes, and seems sensible.
    var devicesByExternalUUID = [UUID: WBDevice]()

    /// Transactions waiting for a concrete state from central
    var txWaitingForCentral: [WBTransaction] = []

    /// @abstract The outstanding request for a device from the web page, if one is outstanding. Ony one may be outstanding
    /// at any one time and should be policed by a modal dialog box. TODO: how modal is the current solution?
    var requestDeviceTransaction: WBTransaction? = nil

    /// @abstract Filters in use on the current device request transaction.  If nil, that means we are accepting all devices.
    var filters: [[String: AnyObject]]? = nil
    var pickerDevices = [WBDevice]()

    /// Transactions allowed while inactive, to be evaluated when active again
    var inactiveTransactions: [WBTransaction] = []

    var bluetoothAuthorized: Bool {
        switch CBCentralManager.authorization {
        case CBManagerAuthorization.allowedAlways:
            return true
        default:
            return false
        }
    }

    // MARK: - Constructors / destructors
    init(devicePicker: WBPicker, realmID: String) {
        self.devicePicker = devicePicker
        self.realmID = realmID
        super.init()
        centralManager.delegate = self
    }

    // MARK: - Public API
    public func selectDeviceAt(_ index: Int) {
        let device = self.pickerDevices[index]
        device.view = self.requestDeviceTransaction?.webView
        self.requestDeviceTransaction?.resolveAsSuccess(withObject: device)
        self.deviceWasSelected(device)
    }
    public func cancelDeviceSearch() {
        NSLog("User cancelled device selection")
        // ⚠️ The user cancelled message is detected by the javascript layer to send the right
        // error to the application, so it will need to be changed there as well if changing here.
        self.requestDeviceTransaction?.resolveAsFailure(withMessage: "User cancelled")
        self.stopScanForPeripherals()
        self._clearPickerView()
    }
    public func activate() async {
        // restore the internal id links to the devices
        for dev in devicesByExternalUUID.values {
            devicesByInternalUUID[dev.internalUUID] = dev
        }
        isActive = true
        while inactiveTransactions.count > 0 {
            let tx = inactiveTransactions.removeFirst()
            NSLog("Running transaction queued while inactive \(tx)")
            self.triage(transaction: tx)
        }
        NSLog("Activated manager for realm \(realmID)")
    }
    public func deactivate() {
        NSLog("WBManager disconnectAll()")
        stopScanForPeripherals()
        _clearPickerView()
        requestDeviceTransaction?.abandon()
        requestDeviceTransaction = nil
        // the external and internal devices are the same, but tidier to do this in one loop; calling clearState on a device twice is OK.
        for devMap in [devicesByExternalUUID, devicesByInternalUUID] {
            for (_, device) in devMap {
                device.disconnect()
            }
        }
        // do keep external UUID map for reconnects after navigate back
        devicesByInternalUUID = [:]
        isActive = false
    }

    // MARK: - WKScriptMessageHandlerWithReply
    open func handle(
        wkMessage message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard let trans = WBTransaction(withMessage: message, replyHandler: replyHandler) else {
            replyHandler(nil, "Invalid bluetooth message received")
            return
        }
        self.triage(transaction: trans)
    }

    // MARK: - CBCentralManagerDelegate
    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        NSLog("Bluetooth is \(central.state == CBManagerState.poweredOn ? "ON" : "OFF")")
        switch central.state {
        case .unknown, .resetting: ()
        default:
            while txWaitingForCentral.count > 0 {
                let tx = txWaitingForCentral.removeFirst()
                triage(transaction: tx)
            }
        }
    }

    public func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {

        if let filters = self.filters {
            // The scan finds devices advertising any of the filters' services, but as per the
            // spec a device must have all the services of at least one filter.
            let advertisedServices = Set(
                (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
                    + (advertisementData[CBAdvertisementDataOverflowServiceUUIDsKey] as? [CBUUID]
                        ?? [])
            )
            guard
                filters.contains(where: {
                    self._peripheral(peripheral, withServices: advertisedServices, matches: $0)
                })
            else {
                return
            }
        }

        self._addPickerDevice(
            for: peripheral,
            advertisementData: advertisementData,
            RSSI: RSSI
        )
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard
            let device = self.devicesByInternalUUID[peripheral.identifier]
        else {
            NSLog(
                "Unexpected didConnect notification for \(peripheral.name ?? "<no-name>") \(peripheral.identifier)"
            )
            return
        }
        device.didConnect()
    }

    public func centralManager(
        _ central: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error: Error?
    ) {
        guard
            let device = self.devicesByInternalUUID[peripheral.identifier]
        else {
            NSLog(
                "Unexpected didDisconnect notification for unknown device \(peripheral.name ?? "<no-name>") \(peripheral.identifier)"
            )
            return
        }
        device.didDisconnect(error: error)
    }

    public func centralManager(
        _ central: CBCentralManager,
        didFailToConnect peripheral: CBPeripheral,
        error: Error?
    ) {
        NSLog(
            "FAILED TO CONNECT PERIPHERAL UNHANDLED \(error?.localizedDescription ?? "<no error>")"
        )
    }

    // MARK: - UIPickerViewDelegate
    public func pickerView(
        _ pickerView: UIPickerView,
        titleForRow row: Int,
        forComponent component: Int
    ) -> String? {
        // dummy response for making screen shots from the simulator
        // return row == 0 ? "Puck.js 69c5 (82DF60A5-3C0B..." : "Puck.js c728 (9AB342DA-4C27..."
        return self._pv(pickerView, titleForRow: row, forComponent: component)
    }
    public func numberOfComponents(in pickerView: UIPickerView) -> Int {
        return 1
    }

    public func pickerView(_ pickerView: UIPickerView, numberOfRowsInComponent component: Int)
        -> Int
    {
        // dummy response for making screen shots from the simulator
        // return 2
        return self.pickerDevices.count
    }

    // MARK: - Private
    private func triage(transaction: WBTransaction) {
        switch centralManager.state {
        case .resetting, .unknown:
            txWaitingForCentral.append(transaction)
            return
        default: ()
        }

        guard
            transaction.key.typeComponents.count > 0,
            let managerMessageType = ManagerRequests(
                rawValue: transaction.key.typeComponents[0]
            )
        else {
            transaction.resolveAsFailure(
                withMessage: "Request type components not recognised \(transaction.key)"
            )
            return
        }

        switch managerMessageType
        {
        case .device:

            guard let view = WBDevice.DeviceTransactionView(transaction: transaction) else {
                transaction.resolveAsFailure(withMessage: "Bad device request")
                break
            }

            let devUUID = view.externalDeviceUUID
            guard let device = self.devicesByExternalUUID[devUUID]
            else {
                transaction.resolveAsFailure(
                    withMessage: "No known device for device transaction \(transaction)"
                )
                break
            }

            guard isActive else {
                guard view.requestType == .connectGATT else {
                    transaction.resolveAsFailure(
                        withMessage: "View inactive cannot do \(view.requestType.rawValue)"
                    )
                    break
                }
                inactiveTransactions.append(transaction)
                break
            }

            device.triage(view)
        case .getAvailability:
            transaction.resolveAsSuccess(withObject: self.bluetoothAuthorized)
        case .requestDevice:
            guard isActive else {
                transaction.resolveAsFailure(
                    withMessage: "Page cannot request devices in the background"
                )
                break
            }
            guard transaction.key.typeComponents.count == 1
            else {
                transaction.resolveAsFailure(withMessage: "Invalid request type \(transaction.key)")
                break
            }
            let acceptAllDevices = transaction.messageData["acceptAllDevices"] as? Bool ?? false

            let filters = transaction.messageData["filters"] as? [[String: AnyObject]]
            let optionalServices = transaction.messageData["optionalServices"] as? [String] ?? []

            // PROTECT force unwrap see below
            guard acceptAllDevices || filters != nil
            else {
                transaction.resolveAsFailure(
                    withMessage:
                        "acceptAllDevices false but no filters passed: \(transaction.messageData)"
                )
                break
            }
            guard self.requestDeviceTransaction == nil
            else {
                transaction.resolveAsFailure(
                    withMessage: "Previous device request is still in progress"
                )
                break
            }
            guard centralManager.state == .poweredOn else {
                transaction
                    .resolveAsFailure(
                        withMessage: "Bluetooth powered off (\(centralManager.state))"
                    )
                break
            }

            if self.debug {
                NSLog("Requesting device with filters \(filters?.description ?? "nil")")
            }

            self.requestDeviceTransaction = transaction
            if acceptAllDevices {
                self.scanForAllPeripherals()
            } else {
                // force unwrap, but protected by guard above marked PROTECT
                self.scanForPeripherals(with: filters!)
            }
            self.addAlreadyConnectedPeripherals(optionalServices: optionalServices)
            transaction.addCompletionHandler { _, _ in
                self.stopScanForPeripherals()
                self.requestDeviceTransaction = nil
            }
            self.devicePicker.showPicker(self)
        }
    }

    private func deviceWasSelected(_ device: WBDevice) {
        // TODO: think about whether overwriting any existing device is an issue.
        self.devicesByExternalUUID[device.deviceId] = device
        self.devicesByInternalUUID[device.internalUUID] = device
    }

    func scanForAllPeripherals() {
        self._clearPickerView()
        self.filters = nil
        centralManager.scanForPeripherals(withServices: nil, options: nil)
    }
    func scanForPeripherals(with filters: [[String: AnyObject]]) {
        let servicesPerFilter = filters.map { $0["services"] as? [String] ?? [] }

        // A filter without services can match a device advertising anything, so in that case
        // we have to scan for everything and rely on the filtering in didDiscover.
        let servicesCBUUID =
            servicesPerFilter.contains(where: \.isEmpty)
            ? nil
            : self._convertServicesListToCBUUID(servicesPerFilter.flatMap { $0 })

        if self.debug {
            NSLog("Scanning for peripherals... (services: \(servicesCBUUID?.description ?? "all"))")
        }

        self._clearPickerView()
        self.filters = filters
        centralManager.scanForPeripherals(withServices: servicesCBUUID, options: nil)
    }
    /// Adds devices that are already connected to the system (by us, another app or iOS itself) to
    /// the picker, as the Web Bluetooth spec says they should be offered alongside scanned ones.
    /// Must be called after the scan has started as that clears the picker.
    ///
    /// CoreBluetooth only lists connected devices matching services we name, so we only look for
    /// the services the page asked for: a filter's services, or the optionalServices if the filter
    /// has none. We deliberately don't guess at other services to find more devices.
    ///
    /// CoreBluetooth matches these against the GATT services the system has already discovered
    /// on the device, so a device is only found once something has done service discovery on it.
    private func addAlreadyConnectedPeripherals(optionalServices: [String]) {
        // nil filters means acceptAllDevices, which behaves like a single unconstrained filter.
        let filters = self.filters ?? [[:]]
        let optionalServices = Set(self._convertServicesListToCBUUID(optionalServices))
        let requiredServicesPerFilter = filters.map {
            Set(self._convertServicesListToCBUUID($0["services"] as? [String] ?? []))
        }
        let servicesToLookUp = requiredServicesPerFilter.reduce(into: Set<CBUUID>()) {
            $0.formUnion($1.isEmpty ? optionalServices : $1)
        }

        // Retrieval returns peripherals with *any* of the given services, and we can't see a
        // retrieved peripheral's services without connecting, so look up one service at a time to
        // find out exactly which services each peripheral has. These are cheap local calls.
        var servicesByPeripheral = [UUID: (peripheral: CBPeripheral, services: Set<CBUUID>)]()
        for service in servicesToLookUp {
            for peripheral in centralManager.retrieveConnectedPeripherals(withServices: [service]) {
                servicesByPeripheral[peripheral.identifier, default: (peripheral, [])]
                    .services.insert(service)
            }
        }

        for (peripheral, services) in servicesByPeripheral.values {
            // As per the spec a peripheral must have all of a filter's services to match it. A
            // filter without services can only have found it via the optional services.
            let matchesAFilter = zip(filters, requiredServicesPerFilter).contains {
                filter,
                requiredServices in
                let servicesMatch =
                    requiredServices.isEmpty
                    ? !services.isDisjoint(with: optionalServices)
                    : requiredServices.isSubset(of: services)
                return servicesMatch && self._peripheral(peripheral, isIncludedBy: [filter])
            }
            if matchesAFilter {
                self._addPickerDevice(for: peripheral)
            }
        }
    }

    private func _addPickerDevice(
        for peripheral: CBPeripheral,
        advertisementData: [String: Any] = [:],
        RSSI: NSNumber = 0
    ) {
        guard !self.pickerDevices.contains(where: { $0.peripheral == peripheral }) else {
            return
        }

        NSLog(
            "New peripheral \(peripheral.name ?? "<no name>") \(peripheral.identifier) discovered"
        )
        // Reuse any device the page already has, as creating a new one would take over the
        // peripheral's delegate from it.
        let device =
            self.devicesByInternalUUID[peripheral.identifier]
            ?? WBDevice(
                peripheral: peripheral,
                advertisementData: advertisementData,
                RSSI: RSSI,
                manager: self
            )
        self.pickerDevices.append(device)
        self.updatePickerData()
    }

    private func stopScanForPeripherals() {
        if self.centralManager.state == .poweredOn {
            self.centralManager.stopScan()
        }
        self._clearPickerView()

    }

    func updatePickerData() {
        self.pickerDevices.sort(by: {
            if $0.name != nil && $1.name == nil {
                // $1 is "bigger" in that its name is nil
                return true
            }
            // cannot be sorting ids that we haven't discovered
            if $0.name == $1.name {
                return $0.internalUUID.uuidString < $1.internalUUID.uuidString
            }
            if $0.name == nil {
                // $0 is "bigger" as it's nil and the other isn't
                return false
            }
            // forced unwrap protected by logic above
            return $0.name! < $1.name!
        })
        self.devicePicker.updatePicker()
    }
    private func _convertServicesListToCBUUID(_ services: [String]) -> [CBUUID] {
        return services.map {
            servStr -> CBUUID? in
            guard let uuid = UUID(uuidString: servStr.uppercased()) else {
                return nil
            }
            return CBUUID(nsuuid: uuid)
        }.filter { $0 != nil }.map { $0! }
    }

    /// Whether a peripheral with the given services matches a single filter, i.e. has all of the
    /// filter's services, and its name and namePrefix if specified.
    private func _peripheral(
        _ peripheral: CBPeripheral,
        withServices services: Set<CBUUID>,
        matches filter: [String: AnyObject]
    ) -> Bool {
        let requiredServices = Set(
            self._convertServicesListToCBUUID(filter["services"] as? [String] ?? [])
        )
        return requiredServices.isSubset(of: services)
            && self._peripheral(peripheral, isIncludedBy: [filter])
    }

    private func _peripheral(
        _ peripheral: CBPeripheral,
        isIncludedBy filters: [[String: AnyObject]]
    ) -> Bool {
        for filter in filters {

            if let name = filter["name"] as? String {
                guard peripheral.name == name else {
                    continue
                }
            }
            if let namePrefix = filter["namePrefix"] as? String {
                guard
                    let pname = peripheral.name,
                    pname.hasPrefix(namePrefix)
                else {
                    continue
                }
            }
            // All the checks passed, don't need to check another filter.
            return true
        }
        return false
    }

    private func _pv(_ pickerView: UIPickerView, titleForRow row: Int, forComponent component: Int)
        -> String
    {

        let dev = self.pickerDevices[row]
        let id = dev.internalUUID
        guard let name = dev.name
        else {
            return "(\(id))"
        }
        return "\(name) (\(id))"
    }
    private func _clearPickerView() {
        self.pickerDevices = []
        self.updatePickerData()
    }
}
