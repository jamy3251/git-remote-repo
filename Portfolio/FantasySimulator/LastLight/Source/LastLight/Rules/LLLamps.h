#pragma once
#include "CoreMinimal.h"

enum class ELLLamp : uint8 { Hole, Post, Lit, Out };          // 구덩이, 기둥만, 켜짐, 기름이 없어 꺼짐
enum class ELLFate : uint8 { None, Burned, Called, Left, Fell };

/**
 * G1 등길과 G2 태우기의 규칙. 액터, 시간, 렌더링을 모른다.
 * 기름 수치는 Emberstead/tools/lamp_model.py 와 같다: 주점 2병, 200m 한 구간 1병, 혼기름 9병.
 * 명령은 될 때만 상태를 바꾸고, 안 되면 false 를 돌려주며 아무것도 건드리지 않는다.
 */
class FLLLamps
{
public:
	static constexpr int32 Slots = 16, CartMax = 8, PerSegment = 4;
	static constexpr int32 TavernOil = 2, SoulOil = 9, DuskOil = 3, DayOil = 2, CallsNeeded = 2, Items = 3;
	static constexpr float Gap = 5000;                        // 등 사이 50m
	static float Spot(int32 I) { return Gap * (I + 1); }

	FLLLamps() { State.Init(ELLLamp::Hole, Slots); }

	// G1
	bool Load();                 // 주점 앞: 수레를 채운다
	bool Take();                 // 수레 -> 어깨
	bool PutBack();
	bool Plant();                // 다음 구덩이에 세운다
	bool Light();
	int32 Next() const;          // 아직 안 켠 첫 자리. 다 켰으면 Slots
	int32 Count(ELLLamp S) const;
	bool IsDone() const { return Next() == Slots; }
	/** 여기까지는 길이 어제 그 자리에 있다. */
	float Frontier() const { return Next() * Gap; }

	// G2
	void Dusk();                 // 이튿날 저녁: 주점 먼저, 남는 기름만큼 앞에서부터 켠다
	void Hear(const FString& Fact) { if (!Fact.IsEmpty()) Known.AddUnique(Fact); }
	bool Strip();                // 걸친 것을 하나 떼어 낸다
	bool IsWeak() const { return Stripped >= Items; }
	bool Call(const FString& Fact);
	bool HasAnswered() const { return Answered.Num() >= CallsNeeded; }
	TArray<FString> CallsLeft() const;
	bool Burn();
	bool Bring();                // 대답을 충분히 들은 뒤 손을 잡았다
	bool Leave(bool bFell);
	void NextDay();              // 사흘째: 하루 벌이와 저녁 점등

	int32 Stock = Slots, Cart = 0, Trips = 0, Oil = 0, Stripped = 0;
	bool bShoulder = false;
	TArray<ELLLamp> State;
	TArray<FString> Known, Answered;
	ELLFate Fate = ELLFate::None;
	FString Told;                // 유족에게 한 말: truth | lie | silence

	void Log(const FString& Kind, const FString& Detail = FString());
	TArray<FString> Journal;
	double Clock = 0;
	static const TCHAR* Name(ELLFate F);

private:
	void Feed(int32 Jars);       // 앞 구간부터 켠다
};
